import { randomUUID } from "node:crypto";
import type { Address, AddressError, Domain } from "@telorun/deploy-protocol";
import { output } from "../output.js";
import { withApp, withStage, type DeployArgv, type DeployCommandRegistration } from "./deploy-command-options.js";
import { notFound } from "./deploy-error.js";
import { finish, scopeOf } from "./deploy-operations.js";
import { printScope } from "./deploy-report.js";
import { allPages, type DeploySession, type Located } from "./deploy-session.js";

/**
 * `telo deploy addresses` and `telo deploy domains`: what an environment's public needs are given,
 * and the custom domains it may give them. Why an address is not routed is printed wherever the
 * host says it: on the address, on each of its domains, and on its wanted rollout.
 */

async function addressesOf(located: Located, signal?: AbortSignal): Promise<Address[]> {
  return allPages((cursor) => located.controlPlane.call("listAddresses", { path: { environment: located.environment.id }, query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => body));
}

/** `code  message`, and the detail beneath it where the host gives one. */
function errorLines(error: AddressError | null, indent: string): string[] {
  if (error === null) return [];
  const out = output();
  return [`${indent}${out.stdout.error("error")}  ${error.code}  ${error.message}`, ...(error.detail ? [`${indent}  ${error.detail}`] : [])];
}

export async function listAddresses(session: DeploySession, operand: string | undefined, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const addresses = await addressesOf(located, signal);
  const out = output();
  for (const address of addresses) {
    out.line(`${address.need}${address.primary ? " (primary)" : ""}  ${address.value ?? "not applied yet"}  ${address.routing}, tls ${address.tls}`);
    for (const line of errorLines(address.error, "  ")) out.line(line);
    if (address.wanted.value !== address.value || address.wanted.error) {
      out.line(`  wanted  ${address.wanted.value}`);
      for (const line of errorLines(address.wanted.error, "    ")) out.line(line);
    }
    for (const domain of address.domains) {
      out.line(`  ${domain.use === "extra" ? "extra" : "domain"}  ${domain.domain}  ${domain.routing}, tls ${domain.tls}`);
      for (const line of errorLines(domain.error, "    ")) out.line(line);
    }
    if (address.dnsRecord) out.line(`  record  ${address.dnsRecord.type} ${address.dnsRecord.name} ${address.dnsRecord.value}  ${address.dnsRecord.status}${address.dnsRecord.note ? `  ${address.dnsRecord.note}` : ""}`);
  }
  out.emit({ ok: true, ...scopeOf(located), addresses });
}

/** Follows the rollout a change of addresses made, if it made one. */
async function followRollout(located: Located, before: string | null, envelope: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
  const environment = (await located.controlPlane.call("getEnvironment", { path: { environment: located.environment.id }, ...(signal ? { signal } : {}) })).body;
  if (environment.latestDeploymentId !== null && environment.latestDeploymentId !== before) {
    const deployment = (await located.controlPlane.call("getDeployment", { path: { deployment: environment.latestDeploymentId }, ...(signal ? { signal } : {}) })).body;
    output().errLine("  rolling out");
    await finish(located, deployment, envelope, signal);
    return;
  }
  output().emit({ ok: true, ...envelope });
}

/** Makes a verified domain a need's address; its extra domains stay as they are. A changed address is rolled out. */
export async function setAddress(session: DeploySession, operand: string, need: string, host: string, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const current = (await addressesOf(located, signal)).find((address) => address.need === need);
  const extraDomains = current ? current.domains.filter((domain) => domain.use === "extra").map((domain) => domain.domain) : [];
  const { body } = await located.controlPlane.call("setAddress", { path: { environment: located.environment.id, need }, body: { domain: host, extraDomains }, ...(signal ? { signal } : {}) });
  output().line(`${body.need}  ${body.wanted.value}`);
  await followRollout(located, located.environment.latestDeploymentId, { ...scopeOf(located), address: body }, signal);
}

async function domainsOf(located: Located, signal?: AbortSignal): Promise<Domain[]> {
  return allPages((cursor) => located.controlPlane.call("listDomains", { path: { environment: located.environment.id }, query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => body));
}

async function domainNamed(located: Located, host: string, signal?: AbortSignal): Promise<Domain> {
  const found = (await domainsOf(located, signal)).find((domain) => domain.domain === host || domain.id === host);
  if (!found) throw notFound(located.controlPlane.address, `${host} is no domain of ${located.app.slug} in ${located.stage.slug}.`);
  return found;
}

function checkLine(domain: Domain): string {
  if (domain.verified) return `verified${domain.verifiedAt ? ` ${domain.verifiedAt}` : ""}`;
  return `unverified${domain.lastCheck ? `, last check ${domain.lastCheck.code}` : ""}`;
}

export async function listDomains(session: DeploySession, operand: string | undefined, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const domains = await domainsOf(located, signal);
  // What routing says of a domain is told on the address it is assigned to.
  const routed = new Map((located.controlPlane.supports("addresses") ? await addressesOf(located, signal) : []).flatMap((address) => address.domains.map((domain) => [domain.domain, domain] as const)));
  const out = output();
  for (const domain of domains) {
    const assigned = domain.assignment ? `  ${domain.assignment.use === "extra" ? "extra of" : "address of"} ${domain.assignment.need}` : "";
    const route = routed.get(domain.domain);
    out.line(`${domain.domain}  ${checkLine(domain)}${assigned}${route ? `  ${route.routing}, tls ${route.tls}` : ""}`);
    for (const line of errorLines(route?.error ?? null, "  ")) out.line(line);
  }
  out.emit({ ok: true, ...scopeOf(located), domains: domains.map((domain) => ({ ...domain, error: routed.get(domain.domain)?.error ?? null })) });
}

/**
 * Adds a custom domain: the records to create are shown, it is checked once now — by the host as it is
 * added, or asked of it after where the host did not — and the host goes on checking it until it is
 * verified, then assigns it and rolls out, whether the CLI waits or not.
 */
export async function addDomain(session: DeploySession, operand: string, host: string, options: { need?: string; extra: boolean }, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const { controlPlane, environment } = located;
  const assign = { use: options.extra ? ("extra" as const) : ("address" as const), ...(options.need !== undefined ? { need: options.need } : {}) };
  const made = (await controlPlane.call("createDomain", { path: { environment: environment.id }, body: { domain: host, assign }, idempotencyKey: randomUUID(), ...(signal ? { signal } : {}) })).body;
  const out = output();
  const connection = (await controlPlane.call("connectDomain", { path: { environment: environment.id, domain: made.id }, ...(signal ? { signal } : {}) })).body;
  out.errLine(`Create ${connection.records.length === 1 ? "this record" : "these records"} at ${host}'s DNS provider:`);
  for (const record of connection.records) out.line(`  ${record.type}  ${record.name}  ${record.value}${record.note ? `  ${record.note}` : ""}`);
  if (connection.connect) out.errLine(`  or approve them all at ${connection.connect.providerName}: ${connection.connect.url}`);
  const checked = made.verified || made.lastCheck !== null ? made : (await controlPlane.call("verifyDomain", { path: { environment: environment.id, domain: made.id }, body: {}, ...(signal ? { signal } : {}) })).body;
  const target = `${options.extra ? "an extra domain of" : "the address of"} ${checked.assignment?.need ?? options.need ?? "the main public need"}`;
  if (checked.verified) {
    out.errLine(`  ${host} is verified: it becomes ${target}, rolled out by ${controlPlane.address}`);
  } else {
    out.errLine(`  ${host} is not verified yet (${checked.lastCheck?.code ?? "not checked"}). ${controlPlane.address} checks it until it is, then makes it ${target} and rolls out.`);
    out.errLine(`  check it now: ${session.nextCommand(`domains verify ${located.app.slug} ${host}`, located.stage)}`);
  }
  out.emit({ ok: true, ...scopeOf(located), domain: checked, records: connection.records });
}

export async function verifyDomain(session: DeploySession, operand: string, host: string, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const domain = await domainNamed(located, host, signal);
  const { body } = await located.controlPlane.call("verifyDomain", { path: { environment: located.environment.id, domain: domain.id }, body: {}, ...(signal ? { signal } : {}) });
  output().line(`${body.domain}  ${checkLine(body)}`);
  output().emit({ ok: true, ...scopeOf(located), domain: body });
}

export async function removeDomain(session: DeploySession, operand: string, host: string, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const domain = await domainNamed(located, host, signal);
  await located.controlPlane.call("deleteDomain", { path: { environment: located.environment.id, domain: domain.id }, ...(signal ? { signal } : {}) });
  output().errLine(`  removed ${domain.domain}${domain.assignment?.use === "address" ? `; ${domain.assignment.need} gets its default address back` : ""}`);
  await followRollout(located, located.environment.latestDeploymentId, { ...scopeOf(located), removed: domain.domain }, signal);
}

export const addressesCommand: DeployCommandRegistration = (yargs, context) =>
  yargs.command("addresses <command>", "List an app's public addresses, and give one a domain", (y) =>
    y
      .command(
        "list [app]",
        "Each public need of what the app runs in a stage, what it is given, and why it is not routed",
        (yy) => withStage(withApp(yy)),
        (argv) => context.run(() => listAddresses(context.session(argv as DeployArgv), argv.app as string | undefined)),
      )
      .command(
        "set <app> <need> <host>",
        "Make a verified domain a public need's address, and roll it out",
        (yy) =>
          withStage(withApp(yy, true))
            .positional("need", { type: "string", demandOption: true, describe: "The public need's path" })
            .positional("host", { type: "string", demandOption: true, describe: "A verified domain of the app in the stage" }),
        (argv) => context.run(() => setAddress(context.session(argv as DeployArgv), argv.app as string, argv.need as string, argv.host as string)),
      )
      .demandCommand(1, "Specify an addresses subcommand (list, set)"),
  );

export const domainsCommand: DeployCommandRegistration = (yargs, context) =>
  yargs.command("domains <command>", "List, add, verify and remove an app's custom domains", (y) =>
    y
      .command(
        "list [app]",
        "The app's custom domains in a stage, whether each is verified, and how it is routed",
        (yy) => withStage(withApp(yy)),
        (argv) => context.run(() => listDomains(context.session(argv as DeployArgv), argv.app as string | undefined)),
      )
      .command(
        "add <app> <host>",
        "Add a domain: shows the records to create, checks them, then the host assigns it and rolls out",
        (yy) =>
          withStage(withApp(yy, true))
            .positional("host", { type: "string", demandOption: true, describe: "The domain" })
            .option("need", { type: "string", requiresArg: true, describe: "The public need it is for; the main address when left out" })
            .option("extra", { type: "boolean", default: false, describe: "Route it to the need besides its address, without a restart; the need must declare customDomains" }),
        (argv) =>
          context.run(() => addDomain(context.session(argv as DeployArgv), argv.app as string, argv.host as string, { extra: argv.extra as boolean, ...(argv.need !== undefined ? { need: argv.need as string } : {}) })),
      )
      .command(
        "verify <app> <host>",
        "Check a domain's records now",
        (yy) => withStage(withApp(yy, true)).positional("host", { type: "string", demandOption: true, describe: "The domain" }),
        (argv) => context.run(() => verifyDomain(context.session(argv as DeployArgv), argv.app as string, argv.host as string)),
      )
      .command(
        "remove <app> <host>",
        "Remove a domain; a need it was the address of gets its default address back",
        (yy) => withStage(withApp(yy, true)).positional("host", { type: "string", demandOption: true, describe: "The domain" }),
        (argv) => context.run(() => removeDomain(context.session(argv as DeployArgv), argv.app as string, argv.host as string)),
      )
      .demandCommand(1, "Specify a domains subcommand (list, add, verify, remove)"),
  );
