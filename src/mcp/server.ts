import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { VocalMcpService } from "./service.js";

const CONTROL_POINTS_JSON_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["tick", "value"],
    properties: {
      tick: { type: "integer", description: "歌い始めを0としたtick位置 (>= 0)。" },
      value: { type: "integer", description: "パラメータ整数値。" },
    },
  },
};

const VOCAL_NOTE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["start", "duration", "pitch", "lyric"],
  properties: {
    start: {
      type: "integer",
      description: "歌い始めを0とした開始位置 (ticks, 四分音符=480)。プリメジャーは変換側で自動加算されます。",
    },
    duration: {
      type: "integer",
      description: "音符長 (ticks, > 0)。",
    },
    pitch: {
      type: "integer",
      description: "MIDIノート番号 (0〜127、中央ハ=60 / Yamaha・Piapro表記: C3 / 国際式SPN: C4)。",
    },
    lyric: {
      type: "string",
      description:
        "日本語音源では1モーラのかな（長音「ー」、末尾促音「みっ」、ブレス「br1」〜「br5」可）、English音源では英単語/音節またはメリスマ「-」。",
    },
    velocity: { type: "integer", description: "VEL ベロシティ (0〜127, 既定64)。" },
    phoneme: { type: "string", description: "明示的X-SAMPA発音記号オーバーライド（lock=1で固定）。" },
    accent: { type: "integer", description: "アクセント (0〜100, 既定50)。" },
    decay: { type: "integer", description: "ディケイ (0〜100, 既定50)。" },
    bend_depth: { type: "integer", description: "ベンド深さ (0〜100, 既定8)。" },
    bend_length: { type: "integer", description: "ベンド長さ (0〜100, 既定0)。" },
    opening: { type: "integer", description: "OPE オープニング開口度 (0〜127, 既定127)。" },
    rise_portamento: { type: "boolean", description: "上行形ポルタメント付加。" },
    fall_portamento: { type: "boolean", description: "下行形ポルタメント付加。" },
    vibrato: {
      type: "object",
      additionalProperties: false,
      properties: {
        type: { type: "integer", description: "ビブラート種別 (0=なし, 1〜4=Normal, 5〜8=Extreme, 9〜12=Fast, 13〜16=Slight)。" },
        length: { type: "integer", description: "ビブラート長 (%: 0〜100, 既定66)。" },
        depth: { description: "ビブラート深さ (0〜127 整数、または [{pos:0..65536, value:0..127}])。" },
        rate: { description: "ビブラート周期 (0〜127 整数、または [{pos:0..65536, value:0..127}])。" },
      },
    },
    evec: {
      type: "object",
      additionalProperties: false,
      description: "E.V.E.C. 意図指定（VSQXインポート制約回避のため vsq4 パラメータ VEL/accent/OPE/decay/BRI/BRE/DYN への近似マッピングとして適用；Original / Soft / Solid で有効）。",
      properties: {
        color: { type: "string", enum: ["soft", "power"], description: "Voice Color (soft=#2, power=#6)。" },
        consonant: { type: "string", enum: ["mild", "strong"], description: "子音拡張 (mild=#2, strong=#6)。" },
        release: { type: "string", enum: ["short", "long"], description: "語尾吐息リリース (short=*#1, long=*#2)。" },
      },
    },
  },
};

const CONTROL_CURVES_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  description: "vsq4 パート制御カーブ群。",
  properties: {
    dynamics: { ...CONTROL_POINTS_JSON_SCHEMA, description: "DYN ダイナミクス (0〜127)。" },
    breathiness: { ...CONTROL_POINTS_JSON_SCHEMA, description: "BRE ブレシネス (0〜127)。" },
    brightness: { ...CONTROL_POINTS_JSON_SCHEMA, description: "BRI ブライトネス (0〜127)。" },
    clearness: { ...CONTROL_POINTS_JSON_SCHEMA, description: "CLE クリアネス (0〜127)。" },
    gender: { ...CONTROL_POINTS_JSON_SCHEMA, description: "GEN ジェンダーファクター (0〜127)。" },
    portamento: { ...CONTROL_POINTS_JSON_SCHEMA, description: "POR ポルタメントタイミング (0〜127)。" },
    pitch_bend: { ...CONTROL_POINTS_JSON_SCHEMA, description: "PIT ピッチベンド (-8192〜8191)。" },
    pitch_bend_sens: { ...CONTROL_POINTS_JSON_SCHEMA, description: "PBS ピッチベンドセンシティビティ (0〜24 semitones)。" },
    growl: { ...CONTROL_POINTS_JSON_SCHEMA, description: "GWL グロウル (VOCALOID4専用, 0〜127)。" },
    cross_synthesis: { ...CONTROL_POINTS_JSON_SCHEMA, description: "XSY クロスシンセシス (VOCALOID4専用, 0〜127)。" },
  },
};

export function createPiaproMcpServer(service: VocalMcpService): Server {
  const server = new Server(
    {
      name: "piapro-v4x-mcp",
      version: "0.2.0",
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: [
        {
          name: "prepare_vocal",
          description:
            "単旋律のボーカル譜面JSON（bpm, notes、任意で singer[Original/Soft/Solid/Dark/Sweet/English]、V4X調声カーブ、ビブラート、E.V.E.C.、テンポ変化、拍子）を検証し、日本語かな/英語歌詞をVOCALOID4発音記号(X-SAMPA)へ変換してジョブ専用フォルダにvsq4 VSQXを生成します。",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["bpm", "notes"],
            properties: {
              bpm: { type: "number", description: "基本テンポ (BPM, 20〜300)。" },
              singer: {
                type: "string",
                description: "使用ボイスバンク (Original / Soft / Solid / Dark / Sweet / English、省略時はOriginalまたは基準VSQX)。",
              },
              xsy_singer: {
                type: "string",
                description: "クロスシンセシス(XSY)副ボイスバンク（主歌手と同一言語）。",
              },
              time_signature: {
                type: "object",
                additionalProperties: false,
                required: ["numerator", "denominator"],
                properties: {
                  numerator: { type: "integer", description: "拍子分子 (1〜16)。" },
                  denominator: { type: "integer", description: "拍子分母 (2, 4, 8, 16)。" },
                },
              },
              tempo_map: {
                type: "array",
                description: "曲中テンポ変化イベント配列 [{tick, bpm}]。",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["tick", "bpm"],
                  properties: {
                    tick: { type: "integer" },
                    bpm: { type: "number" },
                  },
                },
              },
              control_curves: CONTROL_CURVES_JSON_SCHEMA,
              notes: {
                type: "array",
                description: "単旋律の音符配列（重複不可）。",
                items: VOCAL_NOTE_JSON_SCHEMA,
              },
            },
          },
        },
        {
          name: "render_vocal",
          description:
            "prepare_vocal が発行した job_id を受け取り、Windows常用PC上のPiapro Studio通常版（専用VST2 CLIホストまたは非干渉Win32バックグラウンド）で実音声WAVを合成・回収し、デコード・非無音検査と SetWinEventHook 非干渉テレメトリを返します。",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["job_id"],
            properties: {
              job_id: { type: "string", description: "prepare_vocal が返した UUIDv4 job_id。" },
              resume_manual_export: {
                type: "boolean",
                description: "needs_user_action 応答後に手動WAV書き出しを完了した場合のみ true を指定します。",
              },
            },
          },
        },
        {
          name: "list_voicebanks",
          description:
            "Windows実機にインストール・アクティベーション済みの初音ミク V4X / V4 English 全6ボイスバンク一覧（compID、言語、bs/pc、E.V.E.C.対応有無、推奨XSYペア）を返します。",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {},
          },
        },
        {
          name: "evaluate_vocal",
          description:
            "レンダリング済みボーカルWAV (job_id) に対して YIN CMND F0曲線・ノート別セント誤差（ビブラート/ポルタメント保護）・発音タイミング誤差・ビブラート深さ/周期・欠落・クリッピング・伴奏帯域マスキング比を客観評価し、auto_retune=true の場合は音楽的な再調声VSQXジョブを自動生成します。",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["job_id"],
            properties: {
              job_id: { type: "string", description: "評価対象の UUIDv4 job_id。" },
              auto_retune: { type: "boolean", description: "評価結果に基づき再調声済み新規ジョブを自動生成するか。" },
              song_id: { type: "string", description: "伴奏との帯域マスキング比も算出する場合の song_id (任意)。" },
            },
          },
        },
        {
          name: "build_song_project",
          description:
            "共通楽曲フォーマット (SongManifest v1) に基づき、ボーカルトラック群のVSQX生成、Cubase/HALion Sonic互換 SMF Format 1 MIDI (.mid) 書き出し、および48kHz/24-bitステレオマルチステム伴奏WAV合成を一括実行します。",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["title", "bpm", "vocal_tracks", "instrument_tracks"],
            properties: {
              title: { type: "string" },
              theme: { type: "string" },
              bpm: { type: "number" },
              time_signature: {
                type: "object",
                additionalProperties: false,
                required: ["numerator", "denominator"],
                properties: { numerator: { type: "integer" }, denominator: { type: "integer" } },
              },
              tempo_map: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["tick", "bpm"],
                  properties: { tick: { type: "integer" }, bpm: { type: "number" } },
                },
              },
              key: {
                type: "object",
                additionalProperties: false,
                required: ["tonic", "scale"],
                properties: { tonic: { type: "string" }, scale: { type: "string", enum: ["major", "minor"] } },
              },
              sections: {
                type: "array",
                description: "楽曲セクション配列。",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["id", "name", "start_tick", "end_tick"],
                  properties: {
                    id: { type: "string" },
                    name: { type: "string" },
                    start_tick: { type: "integer" },
                    end_tick: { type: "integer" },
                    energy: { type: "number", description: "エネルギー指標 (0.0〜1.0)。" },
                  },
                },
              },
              chords: {
                type: "array",
                description: "コード進行イベント配列。",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["start_tick", "duration", "symbol", "root_midi", "midi_notes"],
                  properties: {
                    start_tick: { type: "integer" },
                    duration: { type: "integer" },
                    symbol: { type: "string" },
                    root_midi: { type: "integer" },
                    bass_midi: { type: "integer" },
                    midi_notes: { type: "array", items: { type: "integer" } },
                  },
                },
              },
              vocal_tracks: {
                type: "array",
                description: "ボーカルトラック配列。",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["id", "name", "notes"],
                  properties: {
                    id: { type: "string" },
                    name: { type: "string" },
                    role: { type: "string", enum: ["lead", "harmony", "double"] },
                    singer: { type: "string" },
                    xsy_singer: { type: "string" },
                    notes: { type: "array", items: VOCAL_NOTE_JSON_SCHEMA },
                    control_curves: CONTROL_CURVES_JSON_SCHEMA,
                    gain_db: { type: "number" },
                    pan: { type: "number" },
                  },
                },
              },
              instrument_tracks: {
                type: "array",
                description: "伴奏インストゥルメントトラック配列。",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["id", "name", "patch", "midi_channel", "gm_program", "notes"],
                  properties: {
                    id: { type: "string" },
                    name: { type: "string" },
                    patch: {
                      type: "string",
                      enum: [
                        "drums",
                        "synth_bass",
                        "electric_piano",
                        "warm_pad",
                        "supersaw_lead",
                        "pluck_arp",
                        "strings",
                      ],
                    },
                    midi_channel: { type: "integer", description: "0〜15 (9 = GM Drums Ch10)。" },
                    gm_program: { type: "integer", description: "0〜127。" },
                    notes: {
                      type: "array",
                      items: {
                        type: "object",
                        additionalProperties: false,
                        required: ["start", "duration", "pitch", "velocity"],
                        properties: {
                          start: { type: "integer" },
                          duration: { type: "integer" },
                          pitch: { type: "integer" },
                          velocity: { type: "integer" },
                        },
                      },
                    },
                    midi_cc: {
                      type: "array",
                      description: "MIDI CC イベント配列 (CC1=Mod, CC7=Vol, CC10=Pan, CC11=Expr, CC64=Sustain)。",
                      items: {
                        type: "object",
                        additionalProperties: false,
                        required: ["tick", "cc", "value"],
                        properties: {
                          tick: { type: "integer" },
                          cc: { type: "integer" },
                          value: { type: "integer" },
                        },
                      },
                    },
                    pitch_bends: {
                      type: "array",
                      items: {
                        type: "object",
                        additionalProperties: false,
                        required: ["tick", "value"],
                        properties: {
                          tick: { type: "integer" },
                          value: { type: "integer", description: "-8192〜8191" },
                        },
                      },
                    },
                    keyswitches: {
                      type: "array",
                      items: {
                        type: "object",
                        additionalProperties: false,
                        required: ["tick", "pitch"],
                        properties: {
                          tick: { type: "integer" },
                          pitch: { type: "integer" },
                          duration: { type: "integer" },
                          velocity: { type: "integer" },
                        },
                      },
                    },
                    vst3_plugin_id: { type: "string", description: "list_instruments で登録済みの32桁16進VST3 plugin_id (任意)。" },
                    vst3_preset_id: { type: "string", description: "list_instrument_presets で登録済みの preset_id (任意)。" },
                    vst3_program: { type: "integer", description: "VST3 初期プログラム番号 0〜127 (任意)。" },
                    vst3_params: {
                      type: "array",
                      items: {
                        type: "object",
                        additionalProperties: false,
                        required: ["param_id", "normalized_value"],
                        properties: {
                          param_id: { type: "integer" },
                          normalized_value: { type: "number" },
                        },
                      },
                    },
                    gain_db: { type: "number" },
                    pan: { type: "number" },
                  },
                },
              },
              target_lufs: { type: "number", description: "目標Integrated LUFS (既定 -14.0)。" },
              true_peak_ceiling_dbtp: { type: "number", description: "True Peak上限 dBTP (既定 -1.0)。" },
            },
          },
        },
        {
          name: "mix_song_project",
          description:
            "build_song_project で作成した song_id の伴奏ステム群とボーカルWAV群を読み込み、EQ・コンプレッサ・キック連動サイドチェイン・ボーカル帯域ダイナミックアンマスキング・ステレオディレイ/リバーブ・ITU-R BS.1770-4 LUFS正規化・Lookahead True-Peakリミッタを適用してマスタリング済みステレオWAVを生成します。",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["song_id"],
            properties: {
              song_id: { type: "string", description: "build_song_project が返した UUIDv4 song_id。" },
              target_lufs: { type: "number", description: "目標Integrated LUFS (既定 -14.0)。" },
              true_peak_ceiling_dbtp: { type: "number", description: "True Peak上限 dBTP (既定 -1.0)。" },
              vocal_job_overrides: {
                type: "object",
                additionalProperties: { type: "string" },
                description: "evaluate_vocal(auto_retune=true) 等で再調声・再レンダリング済みボーカル job_id への差し替えマップ ({ track_id: job_id })。",
              },
            },
          },
        },
        {
          name: "list_instruments",
          description:
            "Windows隔離デスクトップ (WinSta0\\PiaproInstDesktop) 上でプラグイン別サブプロセスにより利用可能なVST3楽器・エフェクトを走査し、登録済み plugin_id カタログ・対応制御・SetWinEventHook 非干渉テレメトリを返します。",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {},
          },
        },
        {
          name: "inspect_instrument",
          description:
            "list_instruments で登録済みの 32桁16進 plugin_id の詳細仕様（Audio/Eventバス、パラメータ一覧、IMidiMapping対応CC、キースイッチ、プログラムリスト、オフライン処理対応、レイテンシ）を返します。任意のDLLパス指定は拒否されます。",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["plugin_id"],
            properties: {
              plugin_id: { type: "string", description: "登録済み32桁16進数 VST3 Class ID。" },
            },
          },
        },
        {
          name: "list_instrument_presets",
          description:
            "登録済み VST3 plugin_id の利用可能な .vstpreset（安全な preset_id 発行）および内蔵プログラムリスト一覧を返します。",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["plugin_id"],
            properties: {
              plugin_id: { type: "string", description: "登録済み32桁16進数 VST3 Class ID。" },
            },
          },
        },
        {
          name: "render_instrument",
          description:
            "登録済み VST3 楽器 plugin_id を用いて、隔離デスクトップ上でオフライン32-bit Float処理・レイテンシ補償・残響テール保持付きの48kHz/24-bit WAVをジョブ専用ディレクトリに書き出します。任意のファイルパスやコマンド入力は受け付けません。",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["plugin_id", "bpm", "notes"],
            properties: {
              plugin_id: { type: "string", description: "list_instruments 登録済みの32桁16進数 VST3 楽器 plugin_id。" },
              preset_id: { type: "string", description: "list_instrument_presets が返した登録済み preset_id (任意)。" },
              program: { type: "integer", description: "初期プログラム番号 0〜127 (任意)。" },
              initial_params: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["param_id", "normalized_value"],
                  properties: {
                    param_id: { type: "integer" },
                    normalized_value: { type: "number" },
                  },
                },
              },
              bpm: { type: "number", description: "基本BPM (20〜300)。" },
              tempo_map: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["tick", "bpm"],
                  properties: { tick: { type: "integer" }, bpm: { type: "number" } },
                },
              },
              time_signature: {
                type: "object",
                additionalProperties: false,
                required: ["numerator", "denominator"],
                properties: { numerator: { type: "integer" }, denominator: { type: "integer" } },
              },
              loops: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["start_tick", "end_tick", "repeat_count"],
                  properties: {
                    start_tick: { type: "integer" },
                    end_tick: { type: "integer" },
                    repeat_count: { type: "integer" },
                  },
                },
              },
              notes: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["start_tick", "duration_ticks", "pitch", "velocity"],
                  properties: {
                    start_tick: { type: "integer" },
                    duration_ticks: { type: "integer" },
                    pitch: { type: "integer" },
                    velocity: { type: "integer" },
                    channel: { type: "integer" },
                    tuning_cents: { type: "number" },
                  },
                },
              },
              keyswitches: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["tick", "pitch"],
                  properties: {
                    tick: { type: "integer" },
                    pitch: { type: "integer" },
                    duration_ticks: { type: "integer" },
                    velocity: { type: "integer" },
                    channel: { type: "integer" },
                  },
                },
              },
              midi_cc: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["tick", "cc", "value"],
                  properties: {
                    tick: { type: "integer" },
                    cc: { type: "integer" },
                    value: { type: "integer" },
                    channel: { type: "integer" },
                  },
                },
              },
              pitch_bends: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["tick", "value"],
                  properties: {
                    tick: { type: "integer" },
                    value: { type: "integer" },
                    channel: { type: "integer" },
                  },
                },
              },
              aftertouch: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["tick", "pressure"],
                  properties: {
                    tick: { type: "integer" },
                    pressure: { type: "integer" },
                    channel: { type: "integer" },
                  },
                },
              },
              poly_pressure: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["tick", "pitch", "pressure"],
                  properties: {
                    tick: { type: "integer" },
                    pitch: { type: "integer" },
                    pressure: { type: "integer" },
                    channel: { type: "integer" },
                  },
                },
              },
              program_changes: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["tick", "program"],
                  properties: {
                    tick: { type: "integer" },
                    program: { type: "integer" },
                    channel: { type: "integer" },
                  },
                },
              },
              parameter_automation: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["tick", "param_id", "normalized_value"],
                  properties: {
                    tick: { type: "integer" },
                    param_id: { type: "integer" },
                    normalized_value: { type: "number" },
                  },
                },
              },
              min_duration_sec: { type: "number" },
              export_aux_buses: { type: "boolean" },
              strict_controls: { type: "boolean" },
            },
          },
        },
        {
          name: "render_song_instruments",
          description:
            "build_song_project で作成した song_id のうち vst3_plugin_id が設定された全伴奏トラックをWindows隔離VST3ホストでレンダリングし、各ステムWAVおよび合算 accompaniment.wav を更新します。",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["song_id"],
            properties: {
              song_id: { type: "string", description: "対象の UUIDv4 song_id。" },
              strict_controls: { type: "boolean" },
            },
          },
        },
      ],
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params;
    const args = rawArgs ?? {};

    try {
      if (name === "prepare_vocal") {
        const { isError, payload } = service.prepareVocal(args);
        return { isError, content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
      }
      if (name === "render_vocal") {
        const { isError, payload } = await service.renderVocal(args);
        return { isError, content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
      }
      if (name === "list_voicebanks") {
        const { isError, payload } = service.listVoicebanks();
        return { isError, content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
      }
      if (name === "evaluate_vocal") {
        const { isError, payload } = service.evaluateVocal(args);
        return { isError, content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
      }
      if (name === "build_song_project") {
        const { isError, payload } = service.buildSongProject(args);
        return { isError, content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
      }
      if (name === "mix_song_project") {
        const { isError, payload } = service.mixSongProject(args);
        return { isError, content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
      }
      if (name === "list_instruments") {
        const { isError, payload } = await service.listInstruments(args);
        return { isError, content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
      }
      if (name === "inspect_instrument") {
        const { isError, payload } = await service.inspectInstrument(args);
        return { isError, content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
      }
      if (name === "list_instrument_presets") {
        const { isError, payload } = await service.listInstrumentPresets(args);
        return { isError, content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
      }
      if (name === "render_instrument") {
        const { isError, payload } = await service.renderInstrument(args);
        return { isError, content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
      }
      if (name === "render_song_instruments") {
        const { isError, payload } = await service.renderSongInstruments(args);
        return { isError, content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
      }

      return {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify(
              { status: "failed", reason_code: "unknown_tool", reason: `未定義のツールです: ${name}` },
              null,
              2
            ),
          },
        ],
      };
    } catch (err) {
      const code =
        typeof (err as { code?: unknown })?.code === "string"
          ? ((err as { code: string }).code)
          : "internal_tool_exception";
      const message = err instanceof Error ? err.message : String(err);
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                status: "failed",
                tool: name,
                reason_code: code,
                reason: `ツール実行中に予期しない例外が発生しました: ${message}`,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  });

  return server;
}
