// Answers the note it was created with.
export const Noted = {
  async create(resource) {
    return {
      async invoke() {
        return resource.note;
      },
    };
  },
};
