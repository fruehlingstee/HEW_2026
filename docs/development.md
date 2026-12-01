# 開発手順と基盤の残作業

## 現在の到達点

Next.js・TypeScript・Tailwind CSSの最小画面、ESLint・Vitest・PostCSS設定、package.json・lockfile、CI、Prismaの設計図（21の表）・初回マイグレーション・シード・DB制約テストを作成済み。業務ロジック・3D・購入画面・店舗画面は未実装。

[PR #86](https://github.com/fruehlingstee/HEW_2026/pull/86) は2026-09-16確認時点で未マージ。レビュー・統合と、Prisma導入を含む [#28](https://github.com/fruehlingstee/HEW_2026/issues/28) の完了を区別する。設計の確認案と作業依存関係は [開発着手レビュー](../plan/development-readiness.md) を参照する。

## ランタイムと起動

.node-versionと.nvmrcのNode.js 24.21.0を使用する。2026-09-16のローカル確認値はNode.js 24.21.0、npm 11.19.0。バージョンファイルだけではNodeはインストールされない。

基盤を含むブランチを取得後、リポジトリのルートで順に実行する。

```sh
node --version
npm --version
npm ci
npm run dev
```

http://localhost:3000 にCakeCanvasの名称とキャッチコピーが表示される。PowerShellでnpmの実行ポリシーエラーが出る場合は `npm.cmd` を使う。最小画面はDB・決済接続なしで起動できる。

## 導入済み・後続の依存関係

| 区分 | 導入済み |
|---|---|
| dependencies | next、react、react-dom、@prisma/client、@prisma/adapter-pg |
| devDependencies | TypeScript、Node/Reactの型、ESLint、eslint-config-next、Vitest、Tailwind CSS、PostCSS関連、prisma、@electric-sql/pglite（DB制約テスト用） |

実際のバージョンはpackage.jsonとpackage-lock.jsonを参照する。既存依存関係の承認状況はPRレビューで確認する。

Prisma・DB接続関連は#28で導入した（7.10.1）。Zodは#36、R3F/dreiは#41など、担当機能の着手時に必要分を追加する。パッケージ追加前に具体的な名前・バージョン・用途・差分を提示する。採用方針だけを追加承認の証跡にしない。

Vercel接続作業ではCLIの導入を推奨する（`npm i -g vercel`）。プロジェクトの依存関係とは別に導入する。接続情報の設定は担当者が行い、Codexは.env系ファイルを読み書きしない。

## ディレクトリ方針

[共通の構成](../plan/issue-reference/02-file-structure.md) を優先する。現時点の実装は `src/app/page.tsx`、`layout.tsx`、`globals.css` と、`src/domain` のデザインの型・料金計算。

- `src/app`: URL、ページの組み立て、Route Handler。
- `src/features`: customization、editor-3d、overview-svgなどの画面機能。
- `src/domain`: React・DB・外部SDKに依存しない型・純粋ロジック。
- `src/server`: actions、services、repositories、db、integrations。
- `src/components/ui`: 共通UI。
- `public/models`: モデルと由来・ライセンス。
- `prisma`: モデル、migration、seed。

将来用の空ディレクトリは作らない。import aliasは `@/* → src/*`。テストは対象の近くに `*.test.ts` を置く。現在のVitest設定はNode環境・`src/**/*.test.ts` が対象で、ReactコンポーネントのDOMテスト環境は未導入。

## 開発コマンド

| コマンド | 内容 |
|---|---|
| npm run dev | next dev |
| npm run build | next build |
| npm start | next start |
| npm run db:generate | prisma generate（`npm ci`・`npm install` のあとにも `postinstall` で自動実行） |
| npm run db:validate | prisma validate |
| npm run db:deploy | prisma migrate deploy（Local・PreviewのDBにマイグレーションを当てる。Productionは別途確認） |
| npm run db:seed | prisma db execute --file prisma/seed.sql（Local・Preview用のシード） |
| npm run typecheck | next typegen && tsc --noEmit |
| npm run lint | eslint . |
| npm test | vitest run |
| npm run test:watch | vitest |

テストは `src/**/*.test.ts` に置く（Vitest・Node環境）。業務ロジックのテストは `src/domain` にある。テストが0件のときは失敗する。

## CIと検証

[ci.yml](../.github/workflows/ci.yml) はmain向けPR、mainへのpush、手動実行で起動し、Node固定版 → npm ci → 型チェック → ESLint → Vitest → ビルドを実行する。

PR #86のコミット `95a3d2befaf89cd28f121ef33386452980c1e229` は [CI成功](https://github.com/fruehlingstee/HEW_2026/actions/runs/34552046180)。PR本文にはローカルの型チェック・lint・ビルド・画面確認の報告がある。後続変更は対象コミットごとに検証する。

## DB（Prisma）

Prisma 7.10.1と、PostgreSQL（Neon）用のアダプター `@prisma/adapter-pg` を使う。`prisma` は `latest` が8.0.0-rcを指すため、版を固定して入れた。

| ファイル | 役目 |
|---|---|
| `prisma/schema.prisma` | DBの設計図。21の表（[ER図](db-er.md)） |
| `prisma/migrations/` | マイグレーション。初回（`20261201013000_init`）の最後に、設計図に書けないCHECK制約を手で足している |
| `prisma/seed.sql` | Local・Preview用のシード。IDを固定しているので、何回実行しても同じになる |
| `src/server/db/constraints.test.ts` | DB制約のテスト。マイグレーションとシードをメモリ上のPostgreSQL（pglite）に当てて確かめる |
| `prisma.config.ts` | Prismaコマンドの設定。`.env.local` があれば読み、`DIRECT_URL` があればマイグレーションに使う |
| `src/server/db/client.ts` | アプリからDBにつなぐ入り口 `getPrisma()`。初めて呼ばれたときに `DATABASE_URL` で接続する |
| `src/generated/prisma/` | `prisma generate` が作るコード。Gitに入れない |
| `.env.example` | 接続先の変数名の見本。値は空 |

- 接続先は `.env.local` に書く。`DATABASE_URL` はアプリ用（プーラー経由）、`DIRECT_URL` はマイグレーション用（直結）。Prisma 7は `.env` を自動で読まない。
- 接続先がなくても、画面の起動・型チェック・lint・テスト・ビルド・CIは動く。`getPrisma()` は呼ばれるまで `DATABASE_URL` を見ない。
- `db:deploy`・`db:seed`・`prisma migrate` は、`DIRECT_URL` があるときだけ動く。Prisma 7.10.1の `prisma migrate diff` は、接続先の設定がないとエラーを出さずに何も出力しないので、何も出ないときはまず `DIRECT_URL` を確かめる。
- 設計図を変えたら、新しいマイグレーションを作る。手で足したCHECK制約はPrismaが消さないが、新しい列に決まりが要るときは、同じように手で足す。
- 開発用の `prisma` コマンドが使う `effect` に、highの脆弱性（[GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw)）が残る。調べる対象は自分たちの `prisma.config.ts` だけで、アプリ本体には入らない。Prisma 7.11の正式版で直る見込み。`npm audit fix --force` は `prisma` を6系に下げるので実行しない。

## #28の残作業

- [ ] 基盤PRのレビューと統合、依存関係の承認状況の確認。
- [x] Prismaのバージョン、generator、接続方式、必要なアダプターを確認し、追加差分を提示する。
- [x] Prismaの最小構成を導入する（依存関係の承認は#28のPRレビューで確認する）。業務モデルは#29以降で扱う。
- [x] #29が必要とするPrisma導入の開始条件を満たす。
- [ ] 別メンバーがREADMEからインストール・起動を再現する。

Prisma導入後のmigration・seed・DB制約テストは#34の成果物。基盤のCI成功だけで#27の設計合意や#34のDB検証を完了にしない。
