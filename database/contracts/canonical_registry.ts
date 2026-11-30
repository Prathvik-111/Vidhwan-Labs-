/**
 * Canonical Interface Registry — Version 1.0
 * Binding across Database, Backend API, and Frontend layers.
 * Derived directly from Vidhwan Techno Solution / Vidhwan Labs Implementation Contracts.
 */

export type Role = 'learner' | 'coach' | 'tenant_admin' | 'platform_admin';

export type TenantType = 'college' | 'school' | 'ngo' | 'company' | 'personal';

export type TenantStatus = 'active' | 'suspended' | 'archived';

export type PackStatus = 'draft' | 'validated' | 'published' | 'retired';

export type AssessmentStatus = 'draft' | 'in_progress' | 'submitted' | 'expired' | 'abandoned';

export type PlanItemStatus =
  | 'scheduled'
  | 'in_progress'
  | 'completed'
  | 'skipped'
  | 'failed'
  | 'superseded';

export type SessionStatus =
  | 'created'
  | 'queued'
  | 'active'
  | 'closed'
  | 'limit_reached'
  | 'blocked'
  | 'failed';

export type FileScanStatus =
  | 'pending'
  | 'uploading'
  | 'processing'
  | 'clean'
  | 'rejected'
  | 'deleted';

export type ConsentStatus = 'granted' | 'revoked' | 'pending_guardian' | 'expired';

export type SafetyProfile = 'adult_standard' | 'minor_safe' | 'sensitive';

export type ConfidenceLevel = 'low' | 'medium' | 'high';

export type LabsProductStatus = 'in_development' | 'beta' | 'available';

export type ActivityType = 'quiz' | 'code' | 'conversation' | 'lesson' | 'reflection';

export type CanonicalErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'STALE_WRITE'
  | 'INVALID_STATE_TRANSITION'
  | 'PACK_VERSION_CONFLICT'
  | 'PLAN_CONFIGURATION_INVALID'
  | 'CONSENT_REQUIRED'
  | 'PACK_DISABLED'
  | 'RATE_LIMITED'
  | 'QUOTA_EXCEEDED'
  | 'ASSESSMENT_CLOSED'
  | 'AI_UNAVAILABLE'
  | 'SANDBOX_UNAVAILABLE'
  | 'UNSUPPORTED_MEDIA'
  | 'INVALID_CURSOR'
  | 'INVALID_INVITE'
  | 'INVALID_CREDENTIALS'
  | 'ACCOUNT_SUSPENDED'
  | 'INTERNAL_ERROR';

export interface SuccessEnvelope<T> {
  data: T;
  meta: {
    requestId: string;
    cursor?: string | null;
    nextCursor?: string | null;
    warnings?: string[];
  };
}

export interface ErrorEnvelope {
  error: {
    code: CanonicalErrorCode;
    message: string;
    fieldErrors?: Record<string, string>;
    details?: Record<string, unknown>;
  };
  meta: {
    requestId: string;
  };
}

export interface PackFieldDefinition {
  key: string;
  labelKey: string;
  type: 'text' | 'select' | 'number';
  required: boolean;
  options?: { value: string; label: string }[];
  placeholder?: string;
}

export interface PackManifest {
  schemaVersion: string;
  pack_id: string;
  version: string;
  display_name: Record<string, string>;
  audience: string;
  safety_profile: SafetyProfile;
  languages: string[];
  goal_types: { id: string; label: Record<string, string> }[];
  taxonomy: {
    id: string;
    code: string;
    parent_code: string | null;
    type: 'domain' | 'topic';
    depth: number;
    weight?: number;
    translations: Record<string, string>;
  }[];
  activities: ActivityType[];
  scoring: {
    formula_version: string;
    min_attempts_medium: number;
    min_attempts_high: number;
    readiness_weights?: Record<string, number>;
    no_single_guarantee_score?: boolean;
  };
  plan_templates: {
    allowed_daily_minutes: number[];
    default_daily_minutes: number;
    template_id: string;
  };
  ai_limits_per_day: {
    conversation_turns: number;
    code_hints: number;
    quiz_explanations: number;
  };
  labels: Record<string, Record<string, string>>;
  consent_requirements: {
    version: string;
    requires_guardian: boolean;
    age_band_required: boolean;
    allowed_age_bands: string[];
  };
  profile_fields: PackFieldDefinition[];
  feature_flags: {
    open_chat: boolean;
    leaderboards: boolean;
    code_sandbox: boolean;
    voice_input: boolean;
  };
}

export const TERMINAL_PLAN_STATUSES: ReadonlySet<PlanItemStatus> = new Set([
  'completed',
  'skipped',
  'failed',
  'superseded',
]);

export const POLICY_BOUNDS = {
  MIN_DAILY_MINUTES: 5,
  MAX_DAILY_MINUTES: 240,
  MAX_EMAIL_LENGTH: 254,
  MAX_DISPLAY_NAME_LENGTH: 100,
  MAX_COHORT_NAME_LENGTH: 120,
  MAX_CONVERSATION_CHARS: 1500,
  MAX_CODE_SOURCE_BYTES: 32_768,
  IDEMPOTENCY_TTL_MS: 24 * 60 * 60 * 1000,
} as const;
