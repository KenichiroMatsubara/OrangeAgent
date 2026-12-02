# 手元の PC（Local Agent）

手元の PC で動く Claude Code に、OrangeAgent の「AI に聞く」から仕事を頼めるようにするプログラムです。PC に入っているアプリの操作や、PC のファイルを使う仕事のためのものです。仕組みは `CONTEXT.md` の「手元の PC（Local Agent）」にあります。

Claude Code の [Channels](https://code.claude.com/docs/en/channels-reference) を使います。Channels はリサーチプレビューの機能で、claude.ai のログインが要ります。

## つなぎ方

Node 26 以上が要ります。このリポジトリを PC に置き、`npm install` を済ませておきます。

1. OrangeAgent の「接続」画面で「ログインコードを表示」を押します。
2. 画面に出る「この PC を手元の PC としてつなぐ」のコマンドを、リポジトリで実行します。

   ```bash
   npm run login -w @mail/local -- <MCP Server の URL> <ログインコード>
   ```

   鍵（Operator Token）は `~/.orangeagent/local.json` に、本人だけが読める形で保存します。90日もちます。

3. Claude Code に一度だけ登録します。

   ```bash
   claude mcp add -s user orangeagent-local -- node <リポジトリ>/apps/local/src/index.ts
   ```

4. Channel を有効にして Claude Code を起動します。

   ```bash
   claude --dangerously-load-development-channels server:orangeagent-local
   ```

起動しているあいだ、「接続」画面に「手元の PC としてつながっています」と出て、チャットが PC に仕事を頼めます。

## 知っておくこと

- Claude Code を起動したままにし、PC をスリープさせないでおきます。スリープから戻ると、自分でつなぎ直します。
- 届いた仕事は、起動した Claude Code がそのフォルダで、その許可の設定のまま行います。人がいないと許可の確認で止まるので、任せてよい操作を Claude Code の設定で先に許可しておきます。
- `-p`（headless）では Channel が登録されないので、対話のセッションで起動します。
- 別の Account にもつなぐときは、`ORANGEAGENT_LOCAL_CONFIG` に別の保存先を指定します。
- やめるときは、「接続」画面でそのログインを取り消します。
