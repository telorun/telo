import { isAdministeredPolicy, type AdministeredPolicy } from "@telorun/authz";
import {
  formatMessage,
  readMessage,
  type ResourceContext,
  type ResourceInstance,
  type ResourceManifest,
  type TextRecord,
} from "@telorun/sdk";

interface ReadPermissionsResource extends ResourceManifest {
  policy: unknown;
}

/** The permissions the policy declares, each description written out in a language. */
class ReadPermissions implements ResourceInstance {
  constructor(
    private readonly policy: AdministeredPolicy,
    private readonly ctx: ResourceContext,
  ) {}

  async invoke(inputs: { lang: string | null }) {
    const lang = inputs.lang ?? this.ctx.translations.fallback;
    return {
      permissions: this.policy.declaredPermissions().map(({ name, description }) => ({
        name,
        description: description === null ? null : this.written(lang, description),
      })),
    };
  }

  private written(lang: string, record: TextRecord): string {
    const shown = this.ctx.translations.translate(lang, record);
    const read = readMessage(shown.text);
    if (!read.ok) {
      throw new Error(`A permission description is not a message: ${read.problems.map((p) => p.message).join("; ")}`);
    }
    return formatMessage(read.message, shown.lang, {});
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export async function create(resource: ReadPermissionsResource, ctx: ResourceContext): Promise<ReadPermissions> {
  const policy = ctx.resolveRef(
    resource.policy,
    isAdministeredPolicy,
    () => `AuthzUi.Api "${resource.metadata.name}": 'policy'`,
    "Authz.RbacPolicy",
  );
  return new ReadPermissions(policy, ctx);
}

export function register(): void {}
