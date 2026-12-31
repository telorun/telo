import { canonicalTypeSchemaId, type ResourceContext, type ResourceInstance, type RuntimeResource } from "@telorun/sdk";
import { buttonSpec, providedButton, type ButtonDisplay, type ButtonSpec } from "./button-display.js";
import { addressSpec, type AddressConfig } from "./address-spec.js";
import { mergeAssets, ResolvedOnce, type AssetFile, type Resolved, type SpecNode } from "./composite.js";
import { isConversationSource } from "./conversation-source.js";
import type { RootSchemas } from "./element.js";
import type { Binding } from "./row-binding.js";
import { resolveElements } from "./prepared-elements.js";
import { uiText } from "./spec-texts.js";

const SWITCHES = ["reasoning", "toolDetail", "usage", "copy"] as const;
const BUTTONS = ["copy", "edit", "regenerate", "attach", "send", "stop"] as const;
/** The commands a chat's header binds under `chat`. */
const COMMANDS = ["exportTranscript", "copyTranscript", "stop", "newConversation"] as const;
/** The buttons on a message, drawn as the look's glyph unless named. */
const MESSAGE_BUTTONS: readonly string[] = ["copy", "edit", "regenerate"];
type ButtonKey = (typeof BUTTONS)[number];

/** Which conversation is shown: the one a page query parameter names, or the caller's latest. */
type ConversationChoice = "latest" | { parameter: string };

type ChatResource = RuntimeResource & {
  source: unknown;
  header?: unknown[] | null;
  placeholder?: unknown;
  starters?: unknown[] | null;
  show?: Partial<Record<(typeof SWITCHES)[number], boolean | null>> | null;
  buttons?: Partial<Record<ButtonKey, unknown>> | null;
  composer?: { actions?: "inside" | "outside" | null } | null;
  conversation?: ConversationChoice | null;
  messageContext?: Record<string, Binding> | null;
  invalidates?: AddressConfig[] | null;
  size?: string | null;
};

/** A command of the default header, drawn by its text (a command's default display). */
const headerCommand = (command: (typeof COMMANDS)[number], text: ReturnType<typeof uiText>): SpecNode => ({
  type: "command",
  command: { root: "chat", path: [command] },
  text,
  button: { type: "text", size: null },
  fill: false,
});

/**
 * The header drawn when the author writes none: a bar whose end holds the export
 * command. Where the address cannot start a new conversation — no parameter names
 * one — the command that does comes before it.
 */
function defaultHeader(conversation: ConversationChoice | null): SpecNode {
  const addressed = conversation !== null && conversation !== "latest";
  return {
    type: "bar",
    start: [],
    center: [],
    end: [
      ...(addressed ? [] : [headerCommand("newConversation", uiText("chatNewConversation"))]),
      headerCommand("exportTranscript", uiText("chatExport")),
    ],
    fill: false,
  };
}

const isStarterObject = (starter: unknown): starter is { prompt: unknown; onChoose?: "send" | "fill" } =>
  typeof starter === "object" && starter !== null && "prompt" in starter;

/** One conversation drawn as a chat: the spec the endpoint offers, where it is
 *  served, and every presentation member with `ui`'s defaults filled. */
class Chat extends ResolvedOnce {
  constructor(
    private readonly resource: ChatResource,
    private readonly ctx: ResourceContext,
  ) {
    super();
  }

  /** Every button's display, a message button left out drawn as a glyph, any other as its text, and each icon file served. */
  private async buttons(owner: string, assets: AssetFile[]): Promise<Record<ButtonKey, ButtonSpec>> {
    const drawn = {} as Record<ButtonKey, ButtonSpec>;
    for (const key of BUTTONS) {
      const written = this.resource.buttons?.[key];
      const display: ButtonDisplay =
        written == null
          ? MESSAGE_BUTTONS.includes(key)
            ? { type: "icon", icon: null, label: "hidden", size: null }
            : { type: "text", size: null }
          : await providedButton(written, this.ctx, () => `'buttons.${key}' of ${owner}`);
      // The chat draws its buttons itself, so one that sets none follows the chat's step.
      const button = await buttonSpec({ ...display, size: display.size ?? this.resource.size ?? null }, owner, `buttons.${key}.icon`);
      assets.push(...button.assets);
      drawn[key] = button.spec;
    }
    return drawn;
  }

  /** The header's nodes over its two roots and the ones around the chat, and the files they need. */
  private async header(owner: string, around: RootSchemas): Promise<{ nodes: SpecNode[]; assets: AssetFile[] }> {
    if (this.resource.header == null) return { nodes: [defaultHeader(this.resource.conversation ?? null)], assets: [] };
    const roots: RootSchemas = {
      ...around,
      conversation: { $ref: canonicalTypeSchemaId("Conversations", "ConversationSummary") },
      chat: {
        type: "object",
        properties: Object.fromEntries(COMMANDS.map((command) => [command, { $ref: canonicalTypeSchemaId("Ui", "Command") }])),
        additionalProperties: false,
      },
    };
    return resolveElements(this.resource.header, { at: "/header", roots, where: `${owner} header` }, this.ctx);
  }

  protected async resolve(roots: RootSchemas): Promise<Resolved> {
    const resource = this.resource;
    const owner = `Ui.Chat '${resource.metadata.name}'`;
    const source = this.ctx.resolveRef(resource.source, isConversationSource, () => `'source' of ${owner}`, "Ui.ConversationSource");
    const show = resource.show ?? {};
    const assets: AssetFile[] = [];
    const buttons = await this.buttons(owner, assets);
    const header = await this.header(owner, roots);
    return {
      node: {
        type: "chat",
        spec: await source.spec(),
        basePath: source.basePath,
        header: header.nodes,
        placeholder: resource.placeholder ?? null,
        starters: (resource.starters ?? []).map(starter => isStarterObject(starter) ? { prompt: starter.prompt, onChoose: starter.onChoose ?? "send" } : { prompt: starter, onChoose: "send" }),
        show: {
          reasoning: show.reasoning ?? true,
          toolDetail: show.toolDetail ?? true,
          usage: show.usage ?? true,
          copy: show.copy ?? true,
        },
        buttons,
        composer: { actions: resource.composer?.actions ?? "inside" },
        conversation:
          resource.conversation == null || resource.conversation === "latest"
            ? (resource.conversation ?? null)
            : { parameter: resource.conversation.parameter },
        messageContext: resource.messageContext ?? null,
        invalidates: (resource.invalidates ?? []).map((target, index) => addressSpec(target, this.ctx, `${owner} invalidates[${index}]`)),
        size: resource.size ?? null,
      },
      assets: mergeAssets(assets, header.assets),
    };
  }
}

export async function create(resource: ChatResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new Chat(resource, ctx);
}
