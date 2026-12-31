# piapro-v4x-mcp

**AIで仮調声を作り、続きを人の手で仕上げる。** 初音ミク V4X と Piapro Studio を使って、MCP クライアントから編集可能な VSQX を作成し、Windows で歌声を合成する実験プロジェクトです。

> **開発凍結中** — 動作検証に使ったソースコードを資料として公開しています。更新・サポートの予定はありません。クリプトン・フューチャー・メディア、ヤマハ、Steinberg の公式製品ではありません。

An archived experimental stdio MCP server for editable VOCALOID4 VSQX scores and local vocal rendering with a licensed Piapro Studio installation. No voicebanks, commercial plug-ins or recordings are included.

## どこまでできるか

たとえば「みくがうたうよ」の最後の「よ」だけ音を伸ばす、サビの高音に Solid を混ぜる、英語のフレーズを日本語音源向けに音素で指定する、といった操作を譜面データに残せます。書き出した VSQX は Piapro Studio に読み込んで修正できます。

1. [譜面サンプル A](examples/case-a.json) の JSON を `prepare_vocal` に渡すと、VSQX とジョブ ID が返ります。[サンプル B](examples/case-b.json) は歌詞と終音を変えた例です。
2. `render_vocal` にその ID を渡すと、Windows 上の専用 VST2 ホストで合成し、48 kHz / 24-bit WAV を取得します。
3. `evaluate_vocal` で譜面と歌声の音高やタイミングを比較できます。聴感上の良し悪しは試聴して判断してください。

入力は音符と歌詞を含む譜面です。市販曲からの自動採譜、音源分離、専用ピアノロール GUI、AI モデル本体は含みません。

## ビルドとテスト

Ubuntu と Node.js 24 で検証しました。以下は Windows や音源がなくても実行できます。

```sh
npm ci
npm test
```

テストには TypeScript のビルドを含みます。実機の歌声合成はこのテストの対象外です。

## 実機で使う場合

- Linux 側で OpenSSH の ssh と scp を使用します。Windows 側に OpenSSH Server、Windows PowerShell 5.1、認証済みの初音ミク V4X と Piapro Studio VSTi（通常版、64-bit VST2）が必要です。楽器用 VST3 ホストには .NET 8 SDK も必要です。
- [設定例](.env.example) を `.env` にコピーし、接続先と Windows ユーザー名を設定します。SSH の接続先は同じユーザーで対話入力なしにログインできるよう設定してください。
- ビルド後、MCP クライアントの stdio コマンドに `node`、引数にこのリポジトリ内の `dist/src/index.js` の絶対パスを指定します。
- 合成時は Windows にログインしてロックを解除し、DAW を終了してください。Piapro Studio の多重起動に制約があります。

**実行前の注意**　実機用の処理は Windows の作業フォルダにファイルを転送し、PowerShell、タスクスケジューラ、専用ホストを使ってログインユーザー権限でコードを実行します。信頼できるクライアントとプラグインのみを使い、作業中のプロジェクトは保存して閉じてください。別デスクトップで動作しますが、すべての環境で操作への干渉がないことは保証できません。

## MCP ツール

| 用途 | ツール |
| --- | --- |
| 歌声 | `list_voicebanks`、`prepare_vocal`、`render_vocal`、`evaluate_vocal` |
| 楽曲とミックス | `build_song_project`、`mix_song_project` |
| 実験的な楽器ホスト | `list_instruments`、`inspect_instrument`、`list_instrument_presets`、`render_instrument`、`render_song_instruments` |

[ツール定義](src/mcp/server.ts) · [歌声ホスト](vst-cli/PiaproCli.cs) · [楽器ホスト](vst-inst-cli/) · [テスト](tests/)

## 配布範囲

歌声ライブラリ、商用プラグイン、認証情報、制作に使った録音・歌詞は同梱していません。E.V.E.C. 指定は VSQX の標準パラメータによる近似です。第三者コードの権利表記は [VST3 C API](vst-test-plugins/third_party/vst3_c_api/LICENSE.txt) と [mda JX10](vst-test-plugins/mda_jx10_vst3.cpp) を参照してください。本プロジェクトの独自コードは MIT License（[LICENSE](LICENSE)）で公開しています。同梱テスト用コードの権利表記および各社商標に関する免責事項は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を参照してください。
