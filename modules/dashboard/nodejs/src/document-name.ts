import { acceptedDocument, type DeclarationReader } from "./measured-document.js";

/** What a document calls its dashboard; undefined where it gives no plain name. A text that is no document is refused with what is wrong with it. */
export async function documentName(text: string, reader: DeclarationReader): Promise<string | undefined> {
  const { name } = acceptedDocument(text, "", reader).value;
  return typeof name === "string" ? name : undefined;
}
