import { InvokeError } from "@telorun/sdk";

export const Policy = {
  create: async () => ({
    async invoke({ principal, resource }) {
      const [how, name] = (principal?.subject ?? "").split(":");
      if (how === "denied") return { allow: false };
      if (how === "uncoded" || (how === "about" && [resource.name, resource.key].includes(name))) throw new Error("secret-host refused the connection");
      if (how.startsWith("ERR_")) throw new InvokeError(how, "secret-host says so");
      return { allow: true };
    },
  }),
};
