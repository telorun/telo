import { formatDisplayMessage, type FunctionController, type ResourceManifest, type TextRecord } from "@telorun/sdk";

interface TranslateRecordArgs extends Record<string, unknown> {
  record: TextRecord;
  lang?: string | null;
  values?: Record<string, unknown> | null;
}

/**
 * `I18n.RecordTranslator`: a text record handed over at run time — an error's
 * display message — translated by the application's translations into the
 * language asked for, else the application's own, and formatted with its values
 * as a display message is. A computed record is formatted as written.
 */
export const RecordTranslator: FunctionController<ResourceManifest, TranslateRecordArgs, string> = {
  create(resource, ctx) {
    return {
      call({ record, lang, values }) {
        const shown = ctx.translations.translate(lang ?? ctx.translations.fallback, record);
        return formatDisplayMessage(shown, values ?? {});
      },
    };
  },
};
