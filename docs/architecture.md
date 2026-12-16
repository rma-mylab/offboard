# Offboard 初期リリースの技術方針

[Issue #3](https://github.com/rma-mylab/offboard/issues/3) の検討記録。[PR #7](https://github.com/rma-mylab/offboard/pull/7) で確定した[初期リリース要件](requirements.md)（main の 09686d9）に基づく。単一HTML配布と .ofbd（ZIP＋JSON）は確定済み。[描画比較](render-comparison.md)を実施し、[自作Canvasの機能試作と性能検証](canvas-probe.md)まで実施した。[追加検証](limits.md)を踏まえ、2026-12-16に自作Canvas 2Dを採用する方針を決定した。

## 採用構成

HTML・CSS・JavaScriptで実装し、開発時は機能別に分割する。配布時にコード、スタイル、アイコン、ライセンス表示を単一HTMLにまとめる。複数ファイルは更新時の混在や欠落を招くため、単体化できない根拠が出た場合のみ再検討する。閉域サーバー方式はサーバー不要の条件を満たさない。

| 描画候補 | 利点 | 比較試験で確認する点 |
|---|---|---|
| 自作SVG | 図形単位で選択と変換を扱える | 多数の要素を動かす負担、文字・画像のPNG再現 |
| 自作Canvas 2D | 画面とPNGで描画処理を共有できる | 当たり判定、選択ハンドル、文字配置を自前で管理する負担 |
| Quickdraw core | 選択、履歴、カメラを再利用できる | 既存の編集操作と下記の関係管理を統合する負担 |

自作Canvas 2Dと編集中だけ重ねるHTML入力欄を使う。画面、プレビュー、PNG、印刷で共通の描画命令を使う。日本語変換中はキー操作を横取りせず、確定後に文字列と書式範囲へ変換する。Quickdrawは比較試験だけに使用する。自作方式では階層・接続・複製と編集履歴を一つのモデルで扱え、混合2,000件での同期描画時間にも余裕があった。選択・手書き・履歴などの実装と保守は本プロジェクトで担う。

## Quickdraw の静的調査

対象は [editor.js](https://github.com/quickdrawjs/quickdraw/blob/3755f8dda82e57f47090db5253c9c595c5bb784b/packages/core/src/editor.js#L439-L453) と [store.js](https://github.com/quickdrawjs/quickdraw/blob/3755f8dda82e57f47090db5253c9c595c5bb784b/packages/core/src/store.js#L319-L337)。コードの導入・実行はしていない。

- duplicateSelection は選択要素を浅くコピーし、ID・位置・重なり順を更新する。入れ子や接続先IDの再割当には独自処理が必要。setSelection で子要素をまとめて選ぶだけでは、名前、所属、中心回転を永続化できない。
- transact は一括編集、getSnapshot / loadSnapshot はレコード復元と履歴リセットの候補。独自の関係を別管理するとUndoとずれるため、同じ履歴で扱えるか試す。見出し移動と枠の拡縮を区別する操作や接続点追従の専用APIは調査した2ファイルでは確認できなかった。標準ドラッグを差し替えられない場合はエンジン改修が必要になる。
- contentBounds、viewportPageBounds、setCamera はミニマップにも使える。全体境界は図形を走査するため編集時だけ再計算し、パン時は表示枠だけ更新する案。縮小描画とクリック座標変換の保守が増えるため、まず fitContent とエリア一覧を優先し、ミニマップは性能比較まで保留する。
- #3 の先行調査にあるMIT本体、手書き処理の由来、OFLフォントを採用版で再確認する。ZIP処理を含む依存の版、配布サイズ、ライセンス原文、著作権表示、NOTICE、既知の問題を記録し、強いコピーレフトの依存は避ける。

## 編集モデルと保存

1. 永続IDは crypto.randomUUID() で生成し、ボード内重複を検査する。グループ親、直接所属エリア、親エリア、線の両端の接続先IDと上下左右の接続点を別々に保持する。複製は対象全体の新旧ID表を作ってから内部参照を置換する。範囲外への接続を維持するかは要確認。
2. グループ中心の変換を子に適用し、変換後の接続点から線を再計算する。所属は移動確定時に中心点で判定し、内側優先、同列なら最前面を選ぶ。エリア見出し移動では子孫を一度ずつ移動し、枠変更では所属も中身も変更しない。循環やエリアの6階層目を拒否する。
3. 一操作の差分をまとめて最大100件保持する。画像本体は共有し、履歴から参照中の画像は保持する。表示履歴は分離する。
4. 編集用 .ofbd はZIP内に manifest.json、board.json、assets/、preview.png を格納する。画像は内容ハッシュで共有する。展開前の件数・パス・重複と展開中の総量、画像の実形式・画素数、版、座標、ID参照を検証し、全件成功後だけ編集中のモデルを置換する。上限値は負荷試験後に決める。
5. 手動保存は許可されたファイルへの直接書込みを優先。キャンセル時は未保存のまま戻し、利用不可時はダウンロードを提供する。書込み完了または利用者の保存確認後に該当版だけ復旧領域から削除する。保存中の新しい編集は残す。
6. IndexedDBに最終編集から5秒後、連続編集中は最長30秒間隔で復旧版を保存し、失敗を表示する。自動保存は初期有効。任意の手動保存時バックアップは別枠で直近3世代、初期無効。復元は別ボードで開く。設定から個別・一括削除できるようにする。localStorage は画像本体の保存に使わない。

外部API、CDN、外部フォント、遠隔計測、URL画像取得を使わない。配布時はCSPで既定拒否とし、スクリプトはビルド時のハッシュで許可する。貼付HTMLを直接挿入せず、文字と許可した書式のみ取り込む。

## 保存試験の結果（2026-12-16）

[試験用HTML](../probes/storage.html) を Windows 11 Build 26300 で実行。Playwrightでブラウザごとに新規の一時プロファイルを作り、起動時から offline=true のヘッドレス環境で同じ file:// URL を開いた。IndexedDBの取引完了後にブラウザを終了し、同じプロファイルで再起動した。

| ブラウザ | 前回IDの一致 | showSaveFilePicker の存在 | probe.txt 内容照合 | ページで観測した file: 以外の要求 |
|---|---|---|---|---|
| Chrome 158.0.8127.109 | 一致 | あり | 2回一致 | 0件 |
| Edge 159.0.4402.55 | 一致 | あり | 2回一致 | 0件 |

試験用DBには最後のランダムIDだけを記録する。試験ページは固定のインラインスクリプトを許可しており、配布用CSPの検証は含まない。通常画面では新規の probe.txt を保存し、内容を手動変更してから「同じファイルに上書き」で現在のIDに戻るか確認する。拒否・取消も試す。APIの存在だけでは上書き可否は判断できない。

## 実装Issueと先行作業

| Issue | 作業 | 先行Issue |
|---|---|---|
| [#8](https://github.com/rma-mylab/offboard/issues/8) | 単一HTMLのビルドとオフライン起動試験を整備する | なし |
| [#9](https://github.com/rma-mylab/offboard/issues/9) | ボードモデルと100操作の編集履歴を実装する | #8 |
| [#10](https://github.com/rma-mylab/offboard/issues/10) | 無限キャンバスの描画と表示履歴を実装する | #9 |
| [#11](https://github.com/rma-mylab/offboard/issues/11) | 日本語UIとツール操作の共通部品を実装する | #10 |
| [#12](https://github.com/rma-mylab/offboard/issues/12) | 基本図形・手書き・部分消去と書式を実装する | #11 |
| [#13](https://github.com/rma-mylab/offboard/issues/13) | 選択・複製・ロック・整列と重なり順を実装する | #12 |
| [#14](https://github.com/rma-mylab/offboard/issues/14) | 入れ子グループと追従コネクタを実装する | #13 |
| [#15](https://github.com/rma-mylab/offboard/issues/15) | エリア階層・所属判定・一覧移動を実装する | #14 |
| [#16](https://github.com/rma-mylab/offboard/issues/16) | 日本語IME・部分書式・付箋を実装する | #12 |
| [#17](https://github.com/rma-mylab/offboard/issues/17) | 画像の取込・編集と共有資産管理を実装する | #13 |
| [#18](https://github.com/rma-mylab/offboard/issues/18) | .ofbdの正式スキーマと安全なZIP読書きを実装する | #15、#16、#17 |
| [#19](https://github.com/rma-mylab/offboard/issues/19) | 直接上書きとダウンロード保存を実装する | #18 |
| [#20](https://github.com/rma-mylab/offboard/issues/20) | IndexedDB自動復旧と3世代バックアップを実装する | #19 |
| [#21](https://github.com/rma-mylab/offboard/issues/21) | PNG出力・印刷とブラウザPDF保存を実装する | #15、#16、#17 |
| [#22](https://github.com/rma-mylab/offboard/issues/22) | エリアのプレゼンテーションモードを実装する | #15 |
| [#23](https://github.com/rma-mylab/offboard/issues/23) | 初期リリースの統合受入試験と配布物レビューを行う | #20、#21、#22 |

先に #8 で配布形態と起動試験を確立する。#12 の後は文字編集と基本編集、#13 の後は画像とグループを並行して進められる。#23 は受入試験の記録までとし、マージと正式公開の承認は別途扱う。

## #9 編集モデルの利用方法

[src/board.js](../src/board.js) の Board は描画、選択、カメラ、表示履歴を持たない。パンとズームは #10 で別管理する。現在のカードは文字の反映時だけ編集を記録する。

- create(type, fields) は UUID を付けた未登録の要素を返す。z は背面から昇順の一意な安全整数。get(id) と snapshot() は編集用のコピーを返す。
- edit({ add, update, remove }) に追加要素、更新後の要素全体、削除IDをそれぞれ配列で渡す。同一IDは1回だけ指定する。ドラッグ中は呼ばず、確定時に関連要素をまとめる。削除で切れる参照も同じ操作で外す。結果全体の検査に成功すると1操作になる。
- groupId は親グループ、areaId は直接所属、エリアの parentAreaId は親エリアを指す。connector の start と end は未接続なら省略または null、接続時は targetId と side（top、bottom、left、right）を持つ。接続先からグループ、エリア、線同士を除外した。図形別の詳細は #14 で扱う。
- undo() と redo() は移動できない場合に false を返す。保存用の snapshot() は履歴を変更しない。load(records) は検査成功時だけ全件置換して両履歴を消す。これらはメモリ上の受け渡しであり、正式なファイル形式と外部入力の検証は #18 で扱う。
- image の asset は共有する Blob。差し替え時は新しい Blob を渡す。現状態、差分履歴、呼び出し側のコピーから参照がなくなると回収可能になる。内容ハッシュによる取込時の重複排除は #17 で扱う。

npm test でモデルの回帰試験と単一HTMLの起動試験を実行する。画像参照の試験は Node.js の --expose-gc と WeakRef を使用し、ブラウザの実メモリ使用量は測定しない。
