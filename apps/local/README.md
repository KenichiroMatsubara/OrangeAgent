# 手元の PC（Local Agent）

手元の PC で動く Claude Code に、OrangeAgent の「AI に聞く」や CLI から仕事を頼めるようにするプログラムです。OrangeDesk（`apps/desktop`）を使っているなら、その「リモート操作」でつなぐほうが手間がなく、月にいくらまで使ってよいかも決められます。このプログラムは、OrangeDesk を使わずに Claude Code の Channel としてつなぐためのものです。PC に入っているアプリの操作や、PC のファイルを使う仕事のためのものです。仕組みは `CONTEXT.md` の「手元の PC（Local Agent）」にあります。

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

## PC のブラウザをログインした状態で使う

OrangeAgent の「ブラウザ」画面で保存したログインを PC の Chrome に入れ、Claude Code から使えます。Cloudflare の Browser Run は使いません。上の「つなぎ方」の1と2を済ませ、「ブラウザ」画面でブラウザをオンにしておきます。

```bash
claude mcp add -s user orangeagent-browser -- node <リポジトリ>/apps/local/src/index.ts browser
```

- Claude Code が起動するたびに、保存したログインを受け取り（`~/.orangeagent/browser-state.json`、本人だけが読める形）、ブラウザを開いて [Playwright MCP](https://github.com/microsoft/playwright-mcp) のツールを出します。ツールは `browser_navigate`、`browser_snapshot`、`browser_click` などと、下の `browser_login` です。`browser_run_code_unsafe` は出しません。
- ブラウザは PC に入っている Google Chrome です。プロファイルはメモリの中だけに作るので、ふだんの Chrome のプロファイルでは閲覧せず、終わると消えます。
- 画面を出さずに動かすなら `browser --headless` です。ほかの引数は受け付けません。
- ログインを受け取れないときは、前に受け取ったものを使います。それもなければ、ログインなしで起動します。理由は Claude Code の MCP のログに出ます。
- PC のブラウザで更新されたログインは OrangeAgent に書き戻しません。使うたびにセッションを作り直すサイトでは、OrangeAgent のブラウザのログインが切れることがあります。そのときは「ブラウザ」画面でログインし直します。
- 受け取ったログインは PC に残ります。PC を手放すときは `~/.orangeagent/browser-state.json` を消します。

## ふだんの Chrome のパスワードでログインする

`browser_login` にサイトを渡すと、ふだんの Chrome に保存したパスワードで、そのサイトにログインします。エージェントはパスワードを見ません。ログインできるサイトとユーザー名は `browser_login_sites` で分かります。

- パスワードは Chrome のプロファイルの `Login Data` と `Login Data For Account` から読みます。`Default` 以外のプロファイルを使うときは、`claude mcp add` に `-e ORANGEAGENT_CHROME_PROFILE="Profile 1"` を付けます。この PC の Chrome にまだ届いていないパスワードは使えません。
- 最初の `browser_login` で、macOS がキーチェーンの「Chrome Safe Storage」を使ってよいかを聞きます。**「許可」を押し、「常に許可」は押しません。** 「常に許可」にすると、同じ PC のほかのプログラム（エージェントがシェルで動かすものも）が、黙って鍵を取れるようになります。鍵は、プログラムが終わるまでメモリにだけ置きます。
- ログインは、そのためだけに起動した別の Chrome で行い、終わると閉じます。その間、ほかのブラウザのツールは断られます。開いたページが別のサイトなら何も入力しません。
- 2段階認証や画像認証が出るサイトは、`browser_login` だけでは通れません。人が操作します。
- エージェントは同じ PC でシェルも使えます。シェルからキーチェーンや Chrome のプロファイルを読ませないよう、Claude Code の許可の設定で `security find-generic-password` などを拒否し、サンドボックスで `~/Library/Application Support/Google/Chrome` を読めないようにしておきます。

## 知っておくこと

- Claude Code を起動したままにし、PC をスリープさせないでおきます。スリープから戻ると、自分でつなぎ直します。
- 届いた仕事は、起動した Claude Code がそのフォルダで、その許可の設定のまま行います。人がいないと許可の確認で止まるので、任せてよい操作を Claude Code の設定で先に許可しておきます。
- `-p`（headless）では Channel が登録されないので、対話のセッションで起動します。
- 別の Account にもつなぐときは、`ORANGEAGENT_LOCAL_CONFIG` に別の保存先を指定します。
- やめるときは、「接続」画面でそのログインを取り消します。
