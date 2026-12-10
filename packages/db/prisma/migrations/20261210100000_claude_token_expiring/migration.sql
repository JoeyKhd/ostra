-- Milestone 12 (F-018/c16, Q374's default): a member is told, once, in the panel and by mail, that one
-- of their Claude subscriptions' tokens ends within 14 days. Additive: one enum value.

-- AlterEnum
ALTER TYPE "NotificationKind" ADD VALUE 'claude_token_expiring';
