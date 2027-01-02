import { InvokeError, resolveInvocableDispatcher } from "@telorun/sdk";

export const FailingOnce = {
  async create(resource, ctx) {
    let failed = false;
    const send = resolveInvocableDispatcher(resource.transport, ctx, () => "'transport'");
    return {
      async invoke(inputs, invokeCtx) {
        if (failed) return send(inputs, invokeCtx);
        failed = true;
        throw new InvokeError("ERR_MAIL_NOT_SENT", "the server could not be reached");
      },
      snapshot: () => ({}),
    };
  },
};
