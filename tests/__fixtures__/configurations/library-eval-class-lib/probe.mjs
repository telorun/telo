// Answers whether the kernel handed the amount over as a computed integer or as
// the still-unevaluated expression.
export const Amounted = {
  async create(resource) {
    return {
      async invoke() {
        const { amount } = resource.price;
        return typeof amount === "bigint"
          ? { evaluated: true, amount: Number(amount) }
          : { evaluated: false, amount: null };
      },
    };
  },
};
