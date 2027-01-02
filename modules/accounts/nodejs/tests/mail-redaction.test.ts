import { describe, expect, it } from "vitest";
import { withoutSecrets } from "../src/mail-redaction.js";

const secret = "q7Lr2-VdX9_mKc4TzB8wNy1HsG6fJpA3eUoQ5iRtZkD";
const link = `https://desk.example/sign-in/invitation/${secret}`;
const mail = { link, secret, to: "ada.lovelace@acme.example" };
const redacted = (text: string) => withoutSecrets(text, mail);

// Reached directly: no operation makes a server quote a mail in each of these forms.
describe("what a mail's failure says", () => {
  it("names no link written in full", () => {
    expect(redacted(`554 blocked ${link} as spam`)).toBe("554 blocked <link> as spam");
  });

  it("names no link written without its scheme", () => {
    expect(redacted(`554 blocked ${link.slice("https://".length)} as spam`)).toBe("554 blocked <link> as spam");
  });

  it("names no token on its own, nor a piece of it", () => {
    expect(redacted(`bad token '${secret}'`)).toBe("bad token '<link>'");
    expect(redacted(`cut short at ${secret.slice(5, 17)}...`)).toBe("cut short at <link>...");
  });

  it("names no token broken across lines", () => {
    const [head, tail] = [secret.slice(0, 6), secret.slice(6)];
    expect(redacted(`554 ${head}=\r\n${tail} refused`)).toBe("554 <link> refused");
    expect(redacted(`554-${head}\r\n554 ${tail} refused`)).toBe("554-<link> refused");
    expect(redacted(`{"body":"${head}=\\r\\n${tail}"}`)).toBe('{"body":"<link>"}');
    expect(redacted(`554 https://desk.example/sign-in/invita=\r\ntion/${head}\n ${tail}`)).toBe("554 <link>");
  });

  it("names no address, one broken across lines included", () => {
    expect(redacted("550 <bob@acme.example> and ada.love=\r\nlace@acme.example unknown")).toBe(
      "550 <<address>> and <address> unknown",
    );
    expect(redacted("550 ada.lovelace@ac\r\n me.example unknown")).toBe("550 <address> unknown");
  });

  it("names no address written into another page's query", () => {
    expect(redacted("550 see https://policy.example/why?rcpt=ada.lovelace%40acme.example&ip=1.2.3.4")).toBe(
      "550 see https://policy.example/why?rcpt=<address>&ip=1.2.3.4",
    );
  });

  // Well under a second; scanned again from each character, it takes several times the limit.
  it("does not hold the process up over a long unbroken text", () => {
    const text = "A".repeat(150_000);
    const started = performance.now();
    expect(redacted(text)).toBe(text);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("keeps the rest of an ordinary message", () => {
    const text = "Mail.Smtp \"mailer\": sending through smtp.desk.example:587 failed: 550 5.1.1 unknown user\r\n";
    expect(redacted(text)).toBe(text);
  });
});
