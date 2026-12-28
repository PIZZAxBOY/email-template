import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createTransport } from "nodemailer";

const projectRoot = process.cwd();
const tempDirs = [];

async function loadMailModule() {
  const tempDir = await mkdtemp(join(tmpdir(), "email-address-test-"));
  tempDirs.push(tempDir);

  process.chdir(tempDir);
  const mailModuleUrl = pathToFileURL(resolve(projectRoot, "mail.js")).href;
  return import(`${mailModuleUrl}?case=${crypto.randomUUID()}`);
}

afterAll(async () => {
  process.chdir(projectRoot);
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

test("isValidEmailAddress accepts valid emails and rejects v11-malformed addresses", async () => {
  const { isValidEmailAddress } = await loadMailModule();

  expect(isValidEmailAddress("alice@example.com")).toBe(true);
  expect(isValidEmailAddress("user+tag@sub.example.co.uk")).toBe(true);
  expect(isValidEmailAddress("用户@example.com")).toBe(true);

  expect(isValidEmailAddress('"bob@example.com"')).toBe(false);
  expect(isValidEmailAddress("bob@example.com Bob")).toBe(false);
  expect(isValidEmailAddress("bob@example.com>")).toBe(false);
  expect(isValidEmailAddress("<bob@example.com>")).toBe(false);
  expect(isValidEmailAddress("a@b@example.com")).toBe(false);
  expect(isValidEmailAddress("(unclosed@example.com")).toBe(false);
  expect(isValidEmailAddress("a@localhost")).toBe(false);
  expect(isValidEmailAddress("a@example..com")).toBe(false);
  expect(isValidEmailAddress("alice@example.com, bob@example.com")).toBe(false);
});

test("validateEmails and parseRecipientEmails filter malformed entries and deduplicate", async () => {
  const { validateEmails, parseRecipientEmails } = await loadMailModule();

  expect(
    validateEmails('alice@example.com, "bad@example.com", bob@example.com Bob，carol@example.org'),
  ).toEqual(["alice@example.com", "carol@example.org"]);

  expect(() => validateEmails('"bad@example.com", bob@example.com>')).toThrow("请输入有效的邮箱地址");

  const sendboxText = [
    "alice@example.com",
    "alice@example.com",
    '"quoted@example.com"',
    "trailing@example.com Extra",
    "bob@example.com，carol@example.org",
  ].join("\n");

  expect(parseRecipientEmails(sendboxText)).toEqual([
    "alice@example.com",
    "bob@example.com",
    "carol@example.org",
  ]);
});

test("formatFromAddress and normalizeFromAddress produce valid Nodemailer v11 From headers", async () => {
  const { formatFromAddress, normalizeFromAddress } = await loadMailModule();
  const transport = createTransport({
    streamTransport: true,
    buffer: true,
    newline: "unix",
  });

  expect(formatFromAddress("Alice", "alice@example.com")).toBe("Alice <alice@example.com>");
  expect(formatFromAddress("张三", "alice@example.com")).toBe("张三 <alice@example.com>");
  expect(formatFromAddress("Acme (Sales", "alice@example.com")).toBe('"Acme (Sales" <alice@example.com>');
  expect(formatFromAddress("other@foo.com", "alice@example.com")).toBe('"other@foo.com" <alice@example.com>');
  expect(formatFromAddress('Team "A" \\ B', "alice@example.com")).toBe(
    '"Team \\"A\\" \\\\ B" <alice@example.com>',
  );

  // Legacy unquoted values from existing secrets.json are normalized for v11
  const normalizedUnclosed = normalizeFromAddress("Acme (Sales <alice@example.com>");
  const normalizedDualAddr = normalizeFromAddress("other@foo.com <alice@example.com>");
  expect(normalizedUnclosed).toBe('"Acme (Sales" <alice@example.com>');
  expect(normalizedDualAddr).toBe('"other@foo.com" <alice@example.com>');

  // Verify Nodemailer v11 streamTransport accepts formatted and normalized headers without EENVELOPE
  for (const from of [
    formatFromAddress("Alice", "alice@example.com"),
    formatFromAddress("张三", "alice@example.com"),
    normalizedUnclosed,
    normalizedDualAddr,
  ]) {
    const info = await transport.sendMail({
      from,
      to: "recipient@example.com",
      subject: "Subject",
      text: "Body",
    });
    expect(info.envelope).toEqual({
      from: "alice@example.com",
      to: ["recipient@example.com"],
    });
  }
});
