# Offboard

外部インターネット接続を必要としない、閉域環境向けのブラウザベースのホワイトボードアプリを目指すプロジェクトです。

開発版は単一HTMLで起動し、日本語の入力内容をCanvasに反映できます。[日本語UIとツールの使い方](docs/ui-tools.md)と[キャンバスの操作方法と性能試験](docs/canvas-navigation.md)を参照してください。「ファイル」から [.ofbd ボード](docs/ofbd-v1.md) を開いたり、ダウンロードしたりできます。

## 開発版の起動

Node.jsでリポジトリ直下から `node scripts/build.mjs` を実行し、生成された `dist/offboard.html` をEdgeまたはChromeで開きます。ビルドにnpmパッケージのインストールは不要です。

[ビルド・オフライン試験の手順と依存関係](docs/offline-build.md)

## 開発管理

- [GitHub Issues](https://github.com/rma-mylab/offboard/issues) を開発管理の正本とします。
- [開発ルール](CONTRIBUTING.md) に従って作業します。
- [初期リリース要件定義書](docs/requirements.md)（[Issue #2](https://github.com/rma-mylab/offboard/issues/2)）
- [技術方針と実装計画](docs/architecture.md)

## ライセンス

アプリ内では［ファイル］→［このアプリについて］で、作者情報とライセンスを確認できます。

[MIT License](LICENSE)
