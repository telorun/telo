/** The words the engine writes itself, for a renderer without translations of its own. One that has them passes them instead. */

import { lookupLanguage, readMessage, type Message } from "@telorun/message-format";
import type { ChartPhrases, ChartWords } from "./chart-input.js";

/** A message as it is written: a pattern, or one per plural case. */
type Phrase = string | { readonly plural: string; readonly cases: Readonly<Record<string, string>> };
type Words = Omit<ChartWords, "phrases"> & { readonly phrases: Readonly<Record<keyof ChartPhrases, Phrase>> };

const WORDS: Readonly<Record<string, Words>> = {
  en: {
    x: "Horizontal value", y: "Vertical value", y2: "Other edge", color: "Colour", size: "Size", angle: "Share", text: "Text",
    open: "Open", high: "High", low: "Low", close: "Close", highest: "Highest", upperQuartile: "Upper quartile", median: "Median", lowerQuartile: "Lower quartile", lowest: "Lowest",
    value: "Value", category: "Category", level: "Level", source: "From", target: "To", key: "Area", comparedTo: "Before", change: "Change", kept: "Kept",
    phrases: {
      increase: "{$change} more than {$before}", decrease: "{$change} less than {$before}", unchanged: "Same as before, {$before}",
      moreRows: { plural: "count", cases: { one: "{$count} more row", other: "{$count} more rows" } },
      moreColumns: { plural: "count", cases: { one: "{$count} more column", other: "{$count} more columns" } },
    },
  },
  de: {
    x: "Horizontaler Wert", y: "Vertikaler Wert", y2: "Andere Kante", color: "Farbe", size: "Größe", angle: "Anteil", text: "Text",
    open: "Eröffnung", high: "Hoch", low: "Tief", close: "Schluss", highest: "Höchster", upperQuartile: "Oberes Quartil", median: "Median", lowerQuartile: "Unteres Quartil", lowest: "Niedrigster",
    value: "Wert", category: "Kategorie", level: "Ebene", source: "Von", target: "Nach", key: "Gebiet", comparedTo: "Vorher", change: "Änderung", kept: "Verblieben",
    phrases: {
      increase: "{$change} mehr als {$before}", decrease: "{$change} weniger als {$before}", unchanged: "Wie zuvor, {$before}",
      moreRows: { plural: "count", cases: { one: "{$count} weitere Zeile", other: "{$count} weitere Zeilen" } },
      moreColumns: { plural: "count", cases: { one: "{$count} weitere Spalte", other: "{$count} weitere Spalten" } },
    },
  },
  es: {
    x: "Valor horizontal", y: "Valor vertical", y2: "Otro borde", color: "Color", size: "Tamaño", angle: "Proporción", text: "Texto",
    open: "Apertura", high: "Máximo", low: "Mínimo", close: "Cierre", highest: "Más alto", upperQuartile: "Cuartil superior", median: "Mediana", lowerQuartile: "Cuartil inferior", lowest: "Más bajo",
    value: "Valor", category: "Categoría", level: "Nivel", source: "Desde", target: "Hasta", key: "Zona", comparedTo: "Antes", change: "Cambio", kept: "Conservado",
    phrases: {
      increase: "{$change} más que {$before}", decrease: "{$change} menos que {$before}", unchanged: "Igual que antes, {$before}",
      moreRows: { plural: "count", cases: { one: "{$count} fila más", other: "{$count} filas más" } },
      moreColumns: { plural: "count", cases: { one: "{$count} columna más", other: "{$count} columnas más" } },
    },
  },
  fr: {
    x: "Valeur horizontale", y: "Valeur verticale", y2: "Autre bord", color: "Couleur", size: "Taille", angle: "Part", text: "Texte",
    open: "Ouverture", high: "Plus haut", low: "Plus bas", close: "Clôture", highest: "Le plus élevé", upperQuartile: "Quartile supérieur", median: "Médiane", lowerQuartile: "Quartile inférieur", lowest: "Le plus bas",
    value: "Valeur", category: "Catégorie", level: "Niveau", source: "De", target: "Vers", key: "Zone", comparedTo: "Avant", change: "Évolution", kept: "Conservé",
    phrases: {
      increase: "{$change} de plus que {$before}", decrease: "{$change} de moins que {$before}", unchanged: "Comme avant, {$before}",
      moreRows: { plural: "count", cases: { one: "{$count} ligne de plus", many: "{$count} lignes de plus", other: "{$count} lignes de plus" } },
      moreColumns: { plural: "count", cases: { one: "{$count} colonne de plus", many: "{$count} colonnes de plus", other: "{$count} colonnes de plus" } },
    },
  },
  hi: {
    x: "क्षैतिज मान", y: "लंबवत मान", y2: "दूसरा किनारा", color: "रंग", size: "आकार", angle: "हिस्सा", text: "पाठ",
    open: "आरंभिक", high: "उच्चतम भाव", low: "न्यूनतम भाव", close: "अंतिम", highest: "सबसे अधिक", upperQuartile: "ऊपरी चतुर्थक", median: "माध्यिका", lowerQuartile: "निचला चतुर्थक", lowest: "सबसे कम",
    value: "मान", category: "श्रेणी", level: "स्तर", source: "से", target: "तक", key: "क्षेत्र", comparedTo: "पहले", change: "बदलाव", kept: "बने रहे",
    phrases: {
      increase: "{$before} से {$change} अधिक", decrease: "{$before} से {$change} कम", unchanged: "पहले जितना, {$before}",
      moreRows: { plural: "count", cases: { one: "{$count} और पंक्ति", other: "{$count} और पंक्तियाँ" } },
      moreColumns: { plural: "count", cases: { one: "{$count} और स्तंभ", other: "{$count} और स्तंभ" } },
    },
  },
  it: {
    x: "Valore orizzontale", y: "Valore verticale", y2: "Altro bordo", color: "Colore", size: "Dimensione", angle: "Quota", text: "Testo",
    open: "Apertura", high: "Massimo", low: "Minimo", close: "Chiusura", highest: "Più alto", upperQuartile: "Quartile superiore", median: "Mediana", lowerQuartile: "Quartile inferiore", lowest: "Più basso",
    value: "Valore", category: "Categoria", level: "Livello", source: "Da", target: "A", key: "Area", comparedTo: "Prima", change: "Variazione", kept: "Mantenuto",
    phrases: {
      increase: "{$change} in più di {$before}", decrease: "{$change} in meno di {$before}", unchanged: "Come prima, {$before}",
      moreRows: { plural: "count", cases: { one: "Ancora {$count} riga", other: "Ancora {$count} righe" } },
      moreColumns: { plural: "count", cases: { one: "Ancora {$count} colonna", other: "Ancora {$count} colonne" } },
    },
  },
  ja: {
    x: "横軸の値", y: "縦軸の値", y2: "反対側の端", color: "色", size: "大きさ", angle: "割合", text: "テキスト",
    open: "始値", high: "高値", low: "安値", close: "終値", highest: "最大", upperQuartile: "上位四分位数", median: "中央値", lowerQuartile: "下位四分位数", lowest: "最小",
    value: "値", category: "カテゴリー", level: "階層", source: "開始", target: "終了", key: "地域", comparedTo: "以前", change: "変化", kept: "残存",
    phrases: {
      increase: "{$before} より {$change} 多い", decrease: "{$before} より {$change} 少ない", unchanged: "前と同じ、{$before}",
      moreRows: "ほか {$count} 行",
      moreColumns: "ほか {$count} 列",
    },
  },
  ko: {
    x: "가로 값", y: "세로 값", y2: "다른 쪽 가장자리", color: "색", size: "크기", angle: "비율", text: "텍스트",
    open: "시가", high: "고가", low: "저가", close: "종가", highest: "최고", upperQuartile: "상위 사분위수", median: "중앙값", lowerQuartile: "하위 사분위수", lowest: "최저",
    value: "값", category: "범주", level: "단계", source: "출발", target: "도착", key: "지역", comparedTo: "이전", change: "변화", kept: "유지",
    phrases: {
      increase: "{$before}보다 {$change} 많음", decrease: "{$before}보다 {$change} 적음", unchanged: "이전과 같음, {$before}",
      moreRows: "{$count}개 행 더 있음",
      moreColumns: "{$count}개 열 더 있음",
    },
  },
  nl: {
    x: "Horizontale waarde", y: "Verticale waarde", y2: "Andere rand", color: "Kleur", size: "Grootte", angle: "Aandeel", text: "Tekst",
    open: "Opening", high: "Hoogste koers", low: "Laagste koers", close: "Slot", highest: "Hoogste", upperQuartile: "Bovenste kwartiel", median: "Mediaan", lowerQuartile: "Onderste kwartiel", lowest: "Laagste",
    value: "Waarde", category: "Categorie", level: "Niveau", source: "Van", target: "Naar", key: "Gebied", comparedTo: "Eerder", change: "Verandering", kept: "Behouden",
    phrases: {
      increase: "{$change} meer dan {$before}", decrease: "{$change} minder dan {$before}", unchanged: "Hetzelfde als eerder, {$before}",
      moreRows: { plural: "count", cases: { one: "Nog {$count} rij", other: "Nog {$count} rijen" } },
      moreColumns: { plural: "count", cases: { one: "Nog {$count} kolom", other: "Nog {$count} kolommen" } },
    },
  },
  pl: {
    x: "Wartość pozioma", y: "Wartość pionowa", y2: "Druga krawędź", color: "Kolor", size: "Rozmiar", angle: "Udział", text: "Tekst",
    open: "Otwarcie", high: "Najwyższy kurs", low: "Najniższy kurs", close: "Zamknięcie", highest: "Najwyższa", upperQuartile: "Górny kwartyl", median: "Mediana", lowerQuartile: "Dolny kwartyl", lowest: "Najniższa",
    value: "Wartość", category: "Kategoria", level: "Poziom", source: "Od", target: "Do", key: "Obszar", comparedTo: "Wcześniej", change: "Zmiana", kept: "Zachowane",
    phrases: {
      increase: "{$change} więcej niż {$before}", decrease: "{$change} mniej niż {$before}", unchanged: "Tyle co wcześniej, {$before}",
      moreRows: { plural: "count", cases: { one: "Jeszcze {$count} wiersz", few: "Jeszcze {$count} wiersze", many: "Jeszcze {$count} wierszy", other: "Jeszcze {$count} wiersza" } },
      moreColumns: { plural: "count", cases: { one: "Jeszcze {$count} kolumna", few: "Jeszcze {$count} kolumny", many: "Jeszcze {$count} kolumn", other: "Jeszcze {$count} kolumny" } },
    },
  },
  pt: {
    x: "Valor horizontal", y: "Valor vertical", y2: "Outra margem", color: "Cor", size: "Tamanho", angle: "Proporção", text: "Texto",
    open: "Abertura", high: "Máximo", low: "Mínimo", close: "Fecho", highest: "Mais alto", upperQuartile: "Quartil superior", median: "Mediana", lowerQuartile: "Quartil inferior", lowest: "Mais baixo",
    value: "Valor", category: "Categoria", level: "Nível", source: "De", target: "Para", key: "Área", comparedTo: "Antes", change: "Variação", kept: "Mantido",
    phrases: {
      increase: "{$change} mais do que {$before}", decrease: "{$change} menos do que {$before}", unchanged: "Igual a antes, {$before}",
      moreRows: { plural: "count", cases: { one: "Mais {$count} linha", other: "Mais {$count} linhas" } },
      moreColumns: { plural: "count", cases: { one: "Mais {$count} coluna", other: "Mais {$count} colunas" } },
    },
  },
  ru: {
    x: "Горизонтальное значение", y: "Вертикальное значение", y2: "Другой край", color: "Цвет", size: "Размер", angle: "Доля", text: "Текст",
    open: "Открытие", high: "Максимум", low: "Минимум", close: "Закрытие", highest: "Наибольшее", upperQuartile: "Верхний квартиль", median: "Медиана", lowerQuartile: "Нижний квартиль", lowest: "Наименьшее",
    value: "Значение", category: "Категория", level: "Уровень", source: "Откуда", target: "Куда", key: "Область", comparedTo: "Раньше", change: "Изменение", kept: "Осталось",
    phrases: {
      increase: "На {$change} больше, чем {$before}", decrease: "На {$change} меньше, чем {$before}", unchanged: "Как раньше, {$before}",
      moreRows: { plural: "count", cases: { one: "Ещё {$count} строка", few: "Ещё {$count} строки", many: "Ещё {$count} строк", other: "Ещё {$count} строки" } },
      moreColumns: { plural: "count", cases: { one: "Ещё {$count} столбец", few: "Ещё {$count} столбца", many: "Ещё {$count} столбцов", other: "Ещё {$count} столбца" } },
    },
  },
  tr: {
    x: "Yatay değer", y: "Dikey değer", y2: "Diğer kenar", color: "Renk", size: "Boyut", angle: "Pay", text: "Metin",
    open: "Açılış", high: "Yüksek", low: "Düşük", close: "Kapanış", highest: "En yüksek", upperQuartile: "Üst çeyrek", median: "Medyan", lowerQuartile: "Alt çeyrek", lowest: "En düşük",
    value: "Değer", category: "Kategori", level: "Düzey", source: "Nereden", target: "Nereye", key: "Bölge", comparedTo: "Önce", change: "Değişim", kept: "Kalan",
    phrases: {
      increase: "{$before} değerinden {$change} fazla", decrease: "{$before} değerinden {$change} az", unchanged: "Öncekiyle aynı, {$before}",
      moreRows: "{$count} satır daha",
      moreColumns: "{$count} sütun daha",
    },
  },
  uk: {
    x: "Горизонтальне значення", y: "Вертикальне значення", y2: "Інший край", color: "Колір", size: "Розмір", angle: "Частка", text: "Текст",
    open: "Відкриття", high: "Максимум", low: "Мінімум", close: "Закриття", highest: "Найбільше", upperQuartile: "Верхній квартиль", median: "Медіана", lowerQuartile: "Нижній квартиль", lowest: "Найменше",
    value: "Значення", category: "Категорія", level: "Рівень", source: "Звідки", target: "Куди", key: "Область", comparedTo: "Раніше", change: "Зміна", kept: "Залишилося",
    phrases: {
      increase: "На {$change} більше, ніж {$before}", decrease: "На {$change} менше, ніж {$before}", unchanged: "Як раніше, {$before}",
      moreRows: { plural: "count", cases: { one: "Ще {$count} рядок", few: "Ще {$count} рядки", many: "Ще {$count} рядків", other: "Ще {$count} рядка" } },
      moreColumns: { plural: "count", cases: { one: "Ще {$count} стовпець", few: "Ще {$count} стовпці", many: "Ще {$count} стовпців", other: "Ще {$count} стовпця" } },
    },
  },
  zh: {
    x: "横向值", y: "纵向值", y2: "另一侧边缘", color: "颜色", size: "大小", angle: "占比", text: "文本",
    open: "开盘", high: "最高价", low: "最低价", close: "收盘", highest: "最高", upperQuartile: "上四分位数", median: "中位数", lowerQuartile: "下四分位数", lowest: "最低",
    value: "值", category: "类别", level: "层级", source: "从", target: "到", key: "区域", comparedTo: "之前", change: "变化", kept: "保留",
    phrases: {
      increase: "比 {$before} 多 {$change}", decrease: "比 {$before} 少 {$change}", unchanged: "与之前相同，{$before}",
      moreRows: "还有 {$count} 行",
      moreColumns: "还有 {$count} 列",
    },
  },
};

function parsed(phrase: Phrase): Message {
  const read = readMessage(phrase);
  if (!read.ok) throw new TypeError(read.problems.map(({ message }) => message).join("; "));
  return read.message;
}

/** The engine's words in `locale`, by its nearest language, in English where there is none. */
export function chartWords(locale: string): ChartWords {
  const { phrases, ...words } = WORDS[lookupLanguage(locale, Object.keys(WORDS)) ?? "en"]!;
  return { ...words, phrases: Object.fromEntries(Object.entries(phrases).map(([name, phrase]) => [name, parsed(phrase)])) as unknown as ChartPhrases };
}
