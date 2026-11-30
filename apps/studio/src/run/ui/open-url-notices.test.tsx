import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenUrlRequest } from "../open-url-request";
import { OpenUrlNotices } from "./OpenUrlNotices";

let requests: OpenUrlRequest[] = [];

vi.mock("../context", () => ({ useRun: () => ({ openUrlRequests: requests, answerOpenUrl: vi.fn() }) }));

afterEach(cleanup);

describe("OpenUrlNotices", () => {
  it.each([
    ["public", false],
    ["external", true],
    ["invented", true],
  ])("names another site for reach '%s': %s", (reach, another) => {
    requests = [
      {
        id: "r1|https://a.run.test/",
        recordId: "r1",
        appPath: "/w/a/telo.yaml",
        app: "a",
        reach: reach as OpenUrlRequest["reach"],
        address: "https://a.run.test/",
        host: "a.run.test",
        mode: "notice",
      },
    ];
    render(<OpenUrlNotices appPath="/w/a/telo.yaml" />);

    expect(screen.getByRole("link").getAttribute("href")).toBe("https://a.run.test/");
    expect(screen.queryByText(/another site: a\.run\.test/) !== null).toBe(another);
  });
});
