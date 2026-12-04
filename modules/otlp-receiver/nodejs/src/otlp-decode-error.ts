/** A request body that is not a valid OTLP metrics export; the endpoint answers it `400`. */
export class OtlpDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OtlpDecodeError";
  }
}
