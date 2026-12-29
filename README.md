# EPGStation Maintainer

[EPGStation](https://github.com/l3tnun/EPGStation) の録画ファイルとデータベースの不整合を修正するWebUIツール

## 機能

| メニュー | 内容 | 録画ファイルへの影響 |
|---|---|---|
| 移動 | 移動済みの録画ファイルを検索してデータベースのパスを更新 | なし |
| 整理 | 保存先の直下にあるシリーズ物をフォルダーに移動 | 移動 |
| 解除 | スクランブルが残ったTSを解除して元のファイルに上書き | 上書き |
| 登録 | 未登録のTSファイルを解析して録画済みに追加 | なし |
| 削除 | ファイルが存在しない録画をデータベースから削除 | なし |
| 欠損 | 録画時間と容量から欠けている録画を検出して削除 | 削除 |

- 処理の実行前にデータベースを自動でバックアップ（最新の10件）
- 検索結果には「推奨」と「要確認」の判定を表示
- 「整理」では付属ファイル(`.err` と `.program.txt`)も同時に移動
- 「欠損」の削除にはEPGStationの削除機能を使用

## 動作環境

- Docker と Docker Compose
- EPGStation v3(動作確認は v3.0.0-beta4)
- SQLite のデータベース(MySQL は非対応)

## 導入方法

### 1. `compose.yaml` の編集

`volumes` を環境に合わせて変更

| 項目 | 指定する内容 |
|---|---|
| `/mnt:/mnt` | 録画の保存先を含むフォルダー |
| `~/EPGStation:/EPGStation` | EPGStation のフォルダー |

### 2. 起動

```bash
docker compose up -d --build
```

### 3. 初期設定

ブラウザで `http://サーバーのIPアドレス:8890/` を開くと設定画面が表示されます。

| 項目 | 指定する内容 |
|---|---|
| EPGStationのURI | 例: `http://host.docker.internal:8888` |
| MirakurunのURI | 例: `http://host.docker.internal:40772` |
| database.dbのパス | 例: `/EPGStation/data/database.db` |
| 録画の保存先 | EPGStation の `config.yml` にある `recorded` の `name` とフォルダーのパス |

また、「接続を確認」を押すと保存先名が自動で追加されるので、コンテナ内から見たパスを設定してください。

## 使用方法

1. メニューから機能を選択
2. 「録画を検索」を実行
3. 検索結果の判定と比較値を確認
4. 対象の録画を選択して実行

初回は「移動」でDB上に登録されているけど見つからないファイルを修正するのがオススメです。

## 注意事項

- **ログイン機能はありません。** 信頼できるLAN内でのみ使用してください。
- 「解除」による上書きと「欠損」による削除は元に戻せません。
- 「解除」は録画中や視聴中の実行を避けてください。録画に影響する可能性があります。
- 保存先のNASが未接続の状態で起動した場合は、接続後に `docker compose restart` を実行してください。

## 環境変数

| 名前 | 初期値 | 内容 |
|---|---|---|
| `HOST` | `0.0.0.0` | 待ち受けアドレス |
| `PORT` | `8890` | 待ち受けポート |
| `DATA_DIRECTORY` | `/data` | 設定とバックアップの保存先 |
| `ALLOWED_HOSTS` | なし | IPアドレス以外で接続を許可するホスト名(カンマ区切り) |
| `DESCRAMBLE_COMMAND` | `arib-b25-stream-test` | 標準入力と標準出力を使用する解除コマンド |

初期値はDockerイメージでの値です。

## データの保存先

`compose.yaml` と同じ場所の `data` フォルダーに保存されます。

| パス | 内容 |
|---|---|
| `data/settings.json` | 画面で変更した設定 |
| `data/backups/` | データベースのバックアップ |

バックアップを復元する場合は、EPGStation を停止してから `database.db` を置き換えてください。

## 開発

Node.js 24 以降を使用します。

```bash
npm ci
npm run build
npm start
```

```text
src/
├── client/          画面
│   ├── api/         サーバーとの通信
│   ├── settings/    設定画面
│   ├── ui/          画面部品と表示形式
│   └── views/       機能ごとの一覧
└── server/          サーバー
    ├── broadcast/   TSと番組情報の解析
    ├── common/      共通の例外
    ├── config/      設定
    ├── database/    データベース操作
    ├── external/    EPGStationとMirakurunへの接続
    ├── features/    各機能
    ├── jobs/        処理の実行と進捗管理
    ├── library/     録画フォルダーの走査
    └── web/         WebサーバーとAPI
static/              HTMLとCSS
```

## ライセンス

MIT License

第三者の著作物のライセンスは [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt) を参照してください。
