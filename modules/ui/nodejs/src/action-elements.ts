import type { RuntimeResource } from "@telorun/sdk";
import { TEXT_BUTTON, writtenButton } from "./content-elements.js";
import { elementController, preparedElement, withoutAbsent, type PlacedFields } from "./element-controller.js";
import { rowOf } from "./list-element.js";
import { deliveredCall, preparedCall, type MutationCallConfig } from "./mutation-calls.js";
import type { Binding } from "./row-binding.js";

type ButtonResource = RuntimeResource & PlacedFields & { action: MutationCallConfig; button?: unknown };

export const ButtonController = elementController<ButtonResource>("Button", async (resource, { ctx, roots, where }) =>
  preparedElement(resource, ctx, async () => {
    const { written, answer, assets } = await preparedCall(resource.action, { owner: where, where: "action", at: "/action", roots }, "call", ctx);
    const button = (await writtenButton(resource.button, ctx, where)) ?? TEXT_BUTTON;
    return { fields: written, assets: [...assets, ...button.assets], node: (call) => ({ type: "button", action: deliveredCall(call, answer), button: button.spec }) };
  }),
);

type MarkdownResource = RuntimeResource &
  PlacedFields & {
    value: Binding;
    size?: string | null;
    annotations?: { rows: Binding; line: Binding; count?: Binding | null; action: MutationCallConfig } | null;
  };

export const MarkdownController = elementController<MarkdownResource>("Markdown", async (resource, { ctx, roots, where }) =>
  preparedElement(resource, ctx, async () => {
    const { value, size, annotations } = resource;
    const row = annotations == null ? undefined : rowOf(annotations.rows, roots, ctx, `${where}.annotations.rows`);
    const call =
      annotations == null
        ? undefined
        : await preparedCall(annotations.action, { owner: where, where: "annotations.action", at: "/annotations/action", roots: row!.roots }, "call", ctx);
    return {
      fields: { value, size, items: { rows: annotations?.rows, line: annotations?.line, count: annotations?.count }, action: call?.written ?? {} },
      assets: call?.assets ?? [],
      node: (own) => ({
        type: "markdown",
        value: own.value,
        size: own.size ?? null,
        ...(call === undefined ? {} : { annotations: { ...withoutAbsent({ ...own.items, row: row!.schema }), action: deliveredCall(own.action, call.answer) } }),
      }),
    };
  }),
);
