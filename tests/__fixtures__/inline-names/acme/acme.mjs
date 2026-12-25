const titlesOf = (section) => section.titles();

export const Section = {
  create(resource, ctx) {
    const held = (value) => ctx.resolveRef(value, (each) => typeof each?.titles === "function", () => `Acme.Section "${resource.metadata.name}"`, "Acme.Section");
    const titles = () => [
      resource.title,
      ...(resource.first ? titlesOf(held(resource.first)) : []),
      ...(resource.sections ?? []).flatMap((each) => titlesOf(held(each))),
    ];
    return { titles, provide: () => ({ titles }), snapshot: () => ({ title: resource.title }) };
  },
};

export const Outline = {
  create(resource, ctx) {
    const section = () => ctx.resolveRef(resource.section, (each) => typeof each?.titles === "function", () => `Acme.Outline "${resource.metadata.name}"`, "Acme.Section");
    return { invoke: async () => ({ titles: section().titles() }) };
  },
};
