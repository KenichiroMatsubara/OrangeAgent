/**
 * The words the product showing the chat reads its tools, its models, and their levels of effort
 * by. The chat keeps none of them, so that it depends on no product: the product hands them over
 * once, before it shows a conversation (`setChatWords`). Until it does, a tool, a model, and a
 * level are each shown by their own name.
 */

export interface ChatWords {
  /**
   * Each of the product's own tools as a person reads it, by the name its calls carry. A label
   * that ends in a Japanese verb (メールを送る) is said as what the call is doing, did, or failed
   * to do (メールを送りました); a tool left out is shown by `toolLabel` alone.
   */
  readonly toolLabels: Readonly<Record<string, string>>;
  /** Any tool as a person reads it: the product's own by its label, another's however the product names it. */
  readonly toolLabel: (name: string) => string;
  /** A model as a person reads it. */
  readonly modelLabel: (model: string) => string;
  /** A model in the fewest words that still tell it apart, for a control with little room. */
  readonly shortModelLabel: (model: string) => string;
  /** A level of effort as a person reads it. */
  readonly effortLabel: (effort: string) => string;
  /** A level an answer is carried at (尺取) as a person reads it, and what it keeps, in one line; left out, a level is shown by its own name. */
  readonly carryLabel?: (carry: string) => { readonly label: string; readonly description: string } | null;
  /**
   * One call of a tool as a person reads it, from what the call was asked (`npm test を実行する`
   * for a command, `src/app.ts を読む` for a file), or null to say it by the tool's label. Like a
   * label, it ends in a verb and is said as what the call is doing, did, or failed to do.
   */
  readonly callLabel?: (name: string, input: unknown) => string | null;
  /**
   * The product's own words for the approval modes, where its modes mean something else than the
   * chat's own words say; a mode left out keeps the chat's.
   */
  readonly modes?: Readonly<Partial<Record<'read_only' | 'ask' | 'edits' | 'auto' | 'unrestricted', { readonly label: string; readonly description: string }>>>;
}

const own = (name: string): string => name;

/** What the chat says when the product hands over no words: every name as it is. */
export const NO_WORDS: ChatWords = { toolLabels: {}, toolLabel: own, modelLabel: own, shortModelLabel: own, effortLabel: own };

let words: ChatWords = NO_WORDS;

/** Hands the chat the product's words. Every conversation shown afterwards is read by them. */
export const setChatWords = (next: ChatWords): void => {
  words = next;
};

/** The words the product handed over, or `NO_WORDS`. */
export const chatWords = (): ChatWords => words;

/** How a row says a call of a tool: the act itself, then the call running, done, and failed. */
export interface ToolPhrase {
  /** The act, as in 「〜操作は拒否されました」. */
  readonly act: string;
  readonly running: string;
  readonly done: string;
  readonly failed: string;
}

/**
 * How each verb a tool's label ends with is said while the call runs, once it
 * is done, and when it failed, as the browser's phrases say theirs. A label is
 * written as what the tool does (`ChatWords.toolLabels`, 「メールを検索する」);
 * a row says what the call is doing or did (「メールを検索しました」).
 * The longest ending that fits is used, so 「する」 comes last.
 */
const VERBS: ReadonlyArray<readonly [ending: string, running: string, done: string, failed: string]> = [
  ["調べる", "調べています", "調べました", "調べられませんでした"],
  ["換える", "換えています", "換えました", "換えられませんでした"],
  ["変える", "変えています", "変えました", "変えられませんでした"],
  ["入れる", "入れています", "入れました", "入れられませんでした"],
  ["任せる", "任せています", "任せました", "任せられませんでした"],
  ["知らせる", "知らせています", "知らせました", "知らせられませんでした"],
  ["使わせる", "使わせています", "使わせました", "使わせられませんでした"],
  ["送る", "送っています", "送りました", "送れませんでした"],
  ["作る", "作っています", "作りました", "作れませんでした"],
  ["読む", "読んでいます", "読みました", "読めませんでした"],
  ["頼む", "頼んでいます", "頼みました", "頼めませんでした"],
  ["探す", "探しています", "探しました", "探せませんでした"],
  ["移す", "移しています", "移しました", "移せませんでした"],
  ["渡す", "渡しています", "渡しました", "渡せませんでした"],
  ["開く", "開いています", "開きました", "開けませんでした"],
  ["押す", "押しています", "押しました", "押せませんでした"],
  ["選ぶ", "選んでいます", "選びました", "選べませんでした"],
  ["する", "しています", "しました", "できませんでした"],
];

/** A label's phrases, or null when it ends with no verb this table knows, as an MCP Server's tool does. */
export function labelPhrase(label: string): ToolPhrase | null {
  const verb = VERBS.find(([ending]) => label.endsWith(ending));
  if (!verb) return null;
  const [ending, running, done, failed] = verb;
  const stem = label.slice(0, label.length - ending.length);
  return { act: label, running: stem + running, done: stem + done, failed: stem + failed };
}
