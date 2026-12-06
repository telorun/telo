import { InvokeError } from "@telorun/sdk";

export const ERR_XML_MALFORMED = "ERR_XML_MALFORMED";
export const ERR_XML_ENTITY_REFUSED = "ERR_XML_ENTITY_REFUSED";
export const ERR_XML_TOO_LARGE = "ERR_XML_TOO_LARGE";
export const ERR_XML_RECORD_TOO_LARGE = "ERR_XML_RECORD_TOO_LARGE";
export const ERR_XML_FIELD_MISSING = "ERR_XML_FIELD_MISSING";
export const ERR_XML_FIELD_CONVERSION = "ERR_XML_FIELD_CONVERSION";
export const ERR_XML_SELECTOR_INVALID = "ERR_XML_SELECTOR_INVALID";
export const ERR_XML_PREFIX_UNDECLARED = "ERR_XML_PREFIX_UNDECLARED";

export function xmlError(code: string, message: string, data?: Record<string, unknown>): InvokeError {
  return new InvokeError(code, message, data);
}
