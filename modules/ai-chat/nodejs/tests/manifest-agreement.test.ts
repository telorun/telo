import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import { DEFAULT_ATTACHMENT_BOUNDS, DEFAULT_TASK_LIMITS } from "../src/conversation-controller.js";
import { DROPPED_PARTS, PART_EVENTS } from "../src/part-events.js";

function documents(path: string): Array<Record<string, any>> {
  const text = readFileSync(new URL(path, import.meta.url), "utf8");
  // Tags are irrelevant to the shapes read here; each tagged node reads as its text.
  const customTags = ["cel", "ref", "interpolate", "sql"].map((tag) => ({
    tag: `!${tag}`,
    resolve: (value: string) => value,
  }));
  return parseAllDocuments(text, { customTags }).map((doc) => doc.toJS() as Record<string, any>);
}

const named = (docs: Array<Record<string, any>>, name: string) => {
  const doc = docs.find((d) => d.metadata?.name === name);
  if (!doc) throw new Error(`no document named ${name}`);
  return doc;
};

const aiDocs = documents("../../../ai/telo.yaml");
const conversationDocs = documents("../../../conversation/telo.yaml");
const chatDocs = documents("../../telo.yaml");
const storeDocs = documents("../../../ai-conversation/telo.yaml");

describe("ai-chat against the manifests it serves", () => {
  it("maps every agent stream part type to an event, or drops it by name", () => {
    const partTypes: string[] = named(aiDocs, "AgentStreamPart").schema.properties.type.enum;
    // The event union holds the reply's events by reference.
    const branches = (name: string): Array<Record<string, any>> =>
      (named(conversationDocs, name).schema.oneOf as Array<Record<string, any>>).flatMap((branch) =>
        branch.$ref ? branches(String(branch.$ref).split("/").at(-1)!) : [branch],
      );
    const eventTypes = branches("Event").map((branch) => branch.properties.type.const);
    const mapped = Object.keys(PART_EVENTS);
    const dropped: readonly string[] = DROPPED_PARTS;
    expect(partTypes.filter((type) => !mapped.includes(type) && !dropped.includes(type))).toEqual([]);
    expect(mapped.filter((type) => dropped.includes(type))).toEqual([]);
    expect([...mapped, ...dropped].filter((type) => !partTypes.includes(type))).toEqual([]);
    expect(Object.values(PART_EVENTS).filter((type) => !eventTypes.includes(type))).toEqual([]);
  });

  it("describes a background task alike in the agent, the store and the contract", () => {
    const agent = named(aiDocs, "BackgroundTask").schema.properties;
    const stored = named(storeDocs, "Task").schema.properties;
    const wire = named(conversationDocs, "Task").schema.properties;
    const settle = named(storeDocs, "SettleTask").inputType.schema.properties;
    const notification = (named(conversationDocs, "Part").schema.oneOf as Array<Record<string, any>>).find(
      (branch) => branch.properties.type.const === "task-notification",
    )!;
    const ended = (agent.state.enum as string[]).filter((state) => state !== "running");

    expect(stored.state.enum).toEqual(agent.state.enum);
    expect(wire.state.enum).toEqual(agent.state.enum);
    expect(settle.state.enum).toEqual(ended);
    expect(notification.properties.state.enum).toEqual(ended);
    // What the agent answers is what a settlement takes and a stored task holds.
    expect(settle.content.anyOf).toEqual(agent.content.anyOf);
    expect(stored.content.anyOf).toEqual([{ type: "null" }, ...agent.content.anyOf]);
    // A wire task is read off a stored one, its content shown as `result`.
    expect(Object.keys(wire).filter((key) => key !== "result" && !(key in stored))).toEqual([]);
  });

  it("takes exactly the conversation contract's turn request beside the idempotency key", () => {
    const own = structuredClone(named(chatDocs, "StartTurn").inputType.schema);
    delete own.properties.idempotencyKey;
    // Only the invocable knows whose type the context is held to; a wire shape names none.
    delete own.properties.messageContext["x-telo-value-schema-from"];
    // The owner is the caller's, and no wire shape carries it.
    delete own.properties.owner;
    own.required = own.required.filter((key: string) => key !== "owner");
    expect(own).toEqual(named(conversationDocs, "TurnRequest").schema);
  });

  it("decodes the contract's turn request, answering the same shape", () => {
    const { inputType, outputType } = named(chatDocs, "DecodeTurnRequest");
    expect(inputType.schema).toEqual({ $ref: "telo:Conversations/TurnRequest" });
    const answered = structuredClone(outputType.schema);
    delete answered.properties.messageContext["x-telo-value-schema-from"];
    expect(answered).toEqual(named(conversationDocs, "TurnRequest").schema);
  });

  it("holds the api's request bodies equal to the contract's shapes", () => {
    const routes = (named(chatDocs, "Api").resources as Array<Record<string, any>>).find((r) => r.kind === "Http.Api")!.routes;
    const body = (operationId: string) => routes.find((route: any) => route.operationId === operationId).request.schema.body;
    expect(body("startTurn")).toEqual(named(conversationDocs, "TurnRequest").schema);
    expect(body("updateConversation")).toEqual(named(conversationDocs, "ConversationPatch").schema);
  });

  it("applies the bounds its schema declares as defaults", () => {
    const { attachments, tasks } = named(chatDocs, "Conversation").schema.properties;
    const bounds = attachments.properties;
    expect(tasks.properties.maxUnattendedTurns.default).toBe(DEFAULT_TASK_LIMITS.maxUnattendedTurns);
    expect({ maxBytes: bounds.maxBytes.default, maxPerMessage: bounds.maxPerMessage.default }).toEqual(
      DEFAULT_ATTACHMENT_BOUNDS,
    );
  });
});
