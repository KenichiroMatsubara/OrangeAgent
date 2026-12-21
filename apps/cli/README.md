# orange（CLI）

OrangeAgent の Account を、ターミナルから鍵で使う CLI です。Account の API のルートと、MCP サーバーのツールを、すべて呼べます。CLI はルートやツールの一覧を自分では持たず、その都度 Account に聞きます。Account にルートやツールが増えれば、CLI でもそのまま使えます。

Node 26 以上が要ります。このリポジトリで `npm install` を済ませると、`npx orange` で動きます。どこからでも `orange` で呼ぶなら `npm link -w @mail/cli` を実行します。

## ログイン

1. OrangeAgent の「接続」画面で「ログインコードを表示」を押します。
2. 画面に出るコマンドを実行します。

   ```bash
   npx orange login <MCP Server の URL> <ログインコード>
   ```

鍵は `~/.orangeagent/cli.json` に、本人だけが読める形で保存します。90日もちます。画面にもシェルの履歴にも鍵は出ません。

「接続」画面で名前を付けて発行した鍵を使うなら、標準入力から渡します。

```bash
pbpaste | npx orange login <MCP Server の URL> --key
```

プログラムに鍵を持たせるときは、環境変数 `ORANGEAGENT_URL`（MCP Server の URL）と `ORANGEAGENT_KEY` で渡します。両方あれば、保存した鍵より先に使います。

## API を呼ぶ

```bash
npx orange routes                 # ルートをすべて出す
npx orange routes skills          # 絞り込む
npx orange get contacts
npx orange post access-tokens name=laptop
npx orange delete access-tokens/:tokenId tokenId=…
npx orange put transcripts --file 総会.m4a
npx orange get artifacts/abc/page --out page.html
```

- パスは Account の下から書きます。`/api/…` から書けば、そのまま送ります。
- パスの `:名前` は、`名前=値` で埋まります。
- `get` と `delete` では `名前=値` がクエリになり、それ以外では JSON の本文になります。

## ツールを呼ぶ

```bash
npx orange tools                  # ツールをすべて出す
npx orange tool mail.search       # 説明と引数
npx orange mail.search query="from:someone@example.com newer_than:7d"
npx orange call drive.read fileId=… --out ./files
```

- ツールの名前は、そのままコマンドになります。`mail.search` でも `mail_search` でも呼べます。
- ツールが返したファイル（メールの添付、Drive のファイルなど）は、`--out <フォルダ>` を付けるとそこに保存します。
- Account につないだ外部の MCP サーバーのツールも、`<サーバー名>_<ツール名>` で呼べます。

## 引数の書き方

| 書き方 | 意味 |
|---|---|
| `名前=値` | 文字列 |
| `名前:=JSON` | 数、`true`、配列、オブジェクト |
| `名前==値` | クエリ |
| `--data <JSON>` | 本文や引数の全体。`@ファイル` でファイルから、`-` で標準入力から読みます |
| `--file <パス>` | このファイルの中身を本文として送ります |
| `--out <パス>` | 返ってきたものの保存先 |
| `--raw` | 応答を整えずにそのまま出します |

## ほかのコマンド

- `npx orange whoami`：どの Account に、だれとしてつながっているか。
- `npx orange skills`、`npx orange skill <名前>`：公開している Skill とその中身。
- `npx orange claude`：同じ鍵で、Claude Code に MCP サーバーとして登録します。鍵は `claude` に渡すだけで、画面には出しません。
- `npx orange logout`：この PC から鍵を消します。サーバーの側で止めるには、「接続」画面で取り消します。

終了コードは、成功が 0、Account やツールが断ったときが 1、使い方の間違いが 2 です。
