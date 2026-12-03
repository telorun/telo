import type { App, Environment, Stage } from "@telorun/deploy-protocol";
import { output } from "../output.js";
import type { ControlPlane } from "./control-plane-client.js";
import type { DeployBuildDocument } from "./deploy-contract.js";
import type { DeployPrompts } from "./deploy-prompts.js";
import { allPages, type DeploySession } from "./deploy-session.js";

/** The need types whose values the host supplies itself: addresses, directories, generated secrets. */
const HOST_SUPPLIED = new Set(["Telo.PublicUrl", "Telo.PublicHostPattern", "Telo.DurableDirectory", "Telo.GeneratedSecretKey", "Telo.GeneratedPassword", "Telo.DesktopHost"]);

/** The inputs an application requires of its environment, as its build document declares them. */
export interface RequiredInputs {
  readonly variables: readonly { readonly name: string; readonly secret: boolean; readonly description: string }[];
  readonly needs: readonly { readonly path: string; readonly fields: readonly { readonly name: string; readonly sensitive: boolean }[] }[];
}

export function requiredInputs(document: DeployBuildDocument): RequiredInputs {
  const variables = [
    ...(document.inputs?.variables ?? []).filter((entry) => entry.required && entry.env !== "" && entry.default === undefined).map((entry) => ({ name: entry.env, secret: false, description: entry.description })),
    ...(document.inputs?.secrets ?? []).filter((entry) => entry.required && entry.env !== "").map((entry) => ({ name: entry.env, secret: true, description: entry.description })),
  ];
  const needs = (document.needs?.needs ?? [])
    .filter((need) => need.required && !need.optional && !HOST_SUPPLIED.has(`${need.type.module}.${need.type.name}`))
    .map((need) => ({ path: need.path, fields: Object.entries(need.fields).map(([name, field]) => ({ name, sensitive: field.sensitive })) }));
  return { variables, needs };
}

/** The environment a deploy supplies: where it is, and how a command acting on it is printed. */
export interface SuppliedEnvironment {
  readonly controlPlane: ControlPlane;
  readonly environment: Environment;
  readonly app: Pick<App, "slug">;
  readonly stage: Pick<Stage, "slug" | "isDefault">;
  readonly session: Pick<DeploySession, "nextCommand">;
}

/**
 * Asks the person at the terminal for every required variable and need value the environment does
 * not set, and saves what they give: one change per command. Where nobody can be asked, what is
 * missing is named, and the host refuses the deployment with `inputs_missing`.
 */
export async function supplyMissingInputs(
  { controlPlane, environment, app, stage, session }: SuppliedEnvironment,
  required: RequiredInputs,
  prompts: DeployPrompts | null,
  signal?: AbortSignal,
): Promise<void> {
  const out = output();
  const missingVariables =
    required.variables.length === 0 || !controlPlane.supports("variables")
      ? []
      : await (async () => {
          const held = new Set(
            (await allPages((cursor) => controlPlane.call("listVariables", { path: { environment: environment.id }, query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => body))).map(
              (variable) => variable.name,
            ),
          );
          return required.variables.filter((variable) => !held.has(variable.name));
        })();
  const missingNeeds =
    required.needs.length === 0 || !controlPlane.supports("needs")
      ? []
      : await (async () => {
          const held = new Set(
            (await allPages((cursor) => controlPlane.call("listNeeds", { path: { environment: environment.id }, query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => body))).map((need) => need.need),
          );
          return required.needs.filter((need) => !held.has(need.path));
        })();
  if (missingVariables.length === 0 && missingNeeds.length === 0) return;
  if (!prompts) {
    out.errLine(`${out.stderr.warn("warning")}  the environment sets none of: ${[...missingVariables.map((variable) => variable.name), ...missingNeeds.map((need) => need.path)].join(", ")}; the deployment needs them.`);
    if (missingVariables.length > 0) out.errLine(`  set them with \`${session.nextCommand(`variables set ${app.slug} <NAME>`, stage)}\``);
    if (missingNeeds.length > 0) out.errLine(`  set them with \`${session.nextCommand(`needs set ${app.slug} <need> <field>`, stage)}\``);
    return;
  }
  const set: Record<string, { value: string; secret: boolean }> = {};
  for (const variable of missingVariables) {
    if (variable.description) out.errLine(`${variable.name}  ${variable.description}`);
    const value = await prompts.ask(variable.name, variable.secret);
    if (value === null) return;
    set[variable.name] = { value, secret: variable.secret };
  }
  if (Object.keys(set).length > 0) {
    await controlPlane.call("writeVariables", { path: { environment: environment.id }, body: { set }, ...(signal ? { signal } : {}) });
    out.errLine(`  saved ${Object.keys(set).join(", ")}`);
  }
  for (const need of missingNeeds) {
    const values: Record<string, string> = {};
    for (const field of need.fields) {
      const value = await prompts.ask(`${need.path} ${field.name}`, field.sensitive);
      if (value === null) return;
      values[field.name] = value;
    }
    // A need's values are replaced whole, so every field is sent.
    await controlPlane.call("setNeed", { path: { environment: environment.id, need: need.path }, body: { values }, ...(signal ? { signal } : {}) });
    out.errLine(`  saved ${need.path}`);
  }
}
