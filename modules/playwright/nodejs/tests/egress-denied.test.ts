import { expect, it } from "vitest";
import { egressDenied } from "../src/index.js";

it("names where the page was led without the credentials its URL holds", () => {
  const { data, message } = egressDenied("http://ada:hunter2@[fd00::5]:8080/admin?page=1");
  expect(data).toEqual({ url: "http://***@[fd00::5]:8080/admin?page=1", host: "[fd00::5]" });
  expect(message).not.toContain("hunter2");
});
