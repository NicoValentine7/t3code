// A copy of agent-harness-core overlay-personal/routing/tiers.json (policy v1.7), used by tests.
import { decodeCommanderRouting } from "./CommanderRouting.ts";

export const testRouting = decodeCommanderRouting({
  schema_version: 1,
  policy_version: "v1.7",
  description:
    "受付から裏方への振り分け基準（POLICY.md の Tier 表）の機械可読版。build_agents.py が検証して ~/.config/agent-routing/tiers.json へ配布する。",
  environments: {
    "20PCM-11": {
      label: "会社 Mac",
      t3_environment_id: "354ffe7c-dd8a-4248-9d75-38352cd30dac",
    },
    "personal-mac": {
      label: "私用 MacBook Air",
      t3_environment_id: "048219d4-97c9-45d5-9fd5-a714b03ae7a1",
    },
  },
  providers: {
    claudeAgent: {
      label: "Claude Code（会社契約枠）",
      models: ["claude-opus-5-5", "claude-fable-5-2", "claude-sonnet-5-5", "claude-haiku-5-5"],
      efforts: ["low", "medium", "high", "xhigh", "max"],
      roles: ["reception", "work", "ui", "backend"],
      environments: ["20PCM-11"],
      max_concurrent: 4,
    },
    codex: {
      label: "Codex（私用の裏方）",
      models: ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra"],
      efforts: ["low", "medium", "high", "xhigh"],
      roles: ["backend"],
      options: {
        serviceTier: "priority",
      },
      max_concurrent: 3,
    },
    antigravity: {
      label: "Antigravity",
      models: ["gemini-4-carbon", "gemini-4-neon", "claude-opus-5-5", "claude-sonnet-5-5"],
      efforts: ["low", "medium", "high"],
      roles: ["reception", "backend"],
      max_concurrent: 3,
    },
  },
  reception: {
    forbidden_model_prefixes: ["gpt-", "o1", "o3", "o4", "codex"],
    order: [
      {
        provider: "antigravity",
        model: "gemini-4-carbon",
        effort: "low",
      },
      {
        provider: "antigravity",
        model: "claude-opus-5-5",
        effort: "low",
      },
      {
        provider: "claudeAgent",
        model: "claude-sonnet-5-5",
        effort: "low",
        environment: "20PCM-11",
      },
      {
        provider: "claudeAgent",
        model: "claude-opus-5-5",
        effort: "low",
        environment: "20PCM-11",
      },
    ],
  },
  failover: {
    codex: [
      {
        provider: "codex",
      },
      {
        provider: "antigravity",
        model: "gemini-4-carbon",
      },
      {
        provider: "claudeAgent",
        model: "claude-opus-5-5",
        environment: "20PCM-11",
      },
    ],
  },
  tiers: [
    {
      id: "tier-0",
      label: "Tier 0（薄い受付・即答）",
      role: "reception",
      mode: "direct",
      summary: "短時間の確認、設定1箇所の軽微変更、非同期の子への受付ディスパッチ",
    },
    {
      id: "tier-work",
      label: "Tier Work（会社系タスク全般）",
      role: "work",
      mode: "delegate",
      summary: "会社業務の調査・実装・文書・レビュー全般",
      candidates: [
        {
          provider: "claudeAgent",
          model: "claude-opus-5-5",
          effort: "high",
          environment: "20PCM-11",
        },
        {
          provider: "claudeAgent",
          model: "claude-fable-5-2",
          effort: "high",
          environment: "20PCM-11",
        },
        {
          provider: "claudeAgent",
          model: "claude-sonnet-5-5",
          effort: "medium",
          environment: "20PCM-11",
        },
        {
          provider: "claudeAgent",
          model: "claude-haiku-5-5",
          effort: "medium",
          environment: "20PCM-11",
        },
      ],
    },
    {
      id: "tier-ui",
      label: "Tier UI（UI専用切り出し）",
      role: "ui",
      mode: "delegate",
      summary: "画面・ボタン・レイアウト・視覚表現。Codex 禁止、look.md 必読",
      candidates: [
        {
          provider: "claudeAgent",
          model: "claude-opus-5-5",
          effort: "low",
          environment: "20PCM-11",
        },
        {
          provider: "claudeAgent",
          model: "claude-fable-5-2",
          effort: "low",
          environment: "20PCM-11",
        },
      ],
    },
    {
      id: "tier-xs",
      label: "Tier XS（私用・ローカル最軽量委譲）",
      role: "backend",
      mode: "delegate",
      summary: "定型的な複数ファイル機械置換、単純テスト追加、独立した小スクリプト",
      candidates: [
        {
          provider: "codex",
          model: "gpt-6.2-sol",
          effort: "low",
        },
        {
          provider: "codex",
          model: "gpt-6.1-terra",
          effort: "medium",
        },
      ],
    },
    {
      id: "tier-s",
      label: "Tier S（私用・ローカル小実装）",
      role: "backend",
      mode: "delegate",
      summary: "仕様明確な小機能・単体テスト・私用 Mac 実機ビルド（2〜4ファイル）",
      candidates: [
        {
          provider: "codex",
          model: "gpt-6.2-sol",
          effort: "medium",
        },
      ],
    },
    {
      id: "tier-m",
      label: "Tier M（私用・ローカル標準）",
      role: "backend",
      mode: "delegate",
      summary: "仕様明確な単一モジュール機能追加・バグ修正＋テスト",
      candidates: [
        {
          provider: "codex",
          model: "gpt-6.2-sol",
          effort: "high",
        },
      ],
    },
    {
      id: "tier-l",
      label: "Tier L（高難度・仕様明確）",
      role: "backend",
      mode: "delegate",
      summary: "複数モジュール変更・複雑な境界条件・並行処理",
      candidates: [
        {
          provider: "codex",
          model: "gpt-6.2-sol",
          effort: "xhigh",
        },
        {
          provider: "claudeAgent",
          model: "claude-opus-5-5",
          effort: "high",
          environment: "20PCM-11",
        },
      ],
    },
    {
      id: "tier-xl",
      label: "Tier XL（超高難度）",
      role: "backend",
      mode: "delegate",
      summary: "サービス横断アーキテクチャ変更・曖昧な深層デバッグ・長期自律探索",
      candidates: [
        {
          provider: "codex",
          model: "gpt-6.2-astra",
          effort: "high",
        },
        {
          provider: "claudeAgent",
          model: "claude-opus-5-5",
          effort: "high",
          environment: "20PCM-11",
        },
      ],
    },
  ],
});
