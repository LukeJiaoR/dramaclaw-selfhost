import { memo, useCallback } from "react";
import { Copy } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

interface NodeIdBadgeProps {
  nodeId: string;
  onClose?: () => void;
}

export const NodeIdBadge = memo(({ nodeId, onClose }: NodeIdBadgeProps) => {
  const { t } = useTranslation();

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(nodeId);
      toast.success(t("nodeToolbar.copied"));
    } catch {
      toast.error(t("nodeToolbar.copyFailed"));
    }
  }, [nodeId, t]);

  return (
    <button
      type="button"
      className="flex w-full items-center gap-2 px-4 py-2 text-sm text-text-dark hover:bg-text-dark/[0.07] focus-visible:bg-text-dark/[0.07]"
      onClick={(event) => {
        event.stopPropagation();
        void handleCopy();
        onClose?.();
      }}
      onPointerDown={(event) => event.stopPropagation()}
      title={t("nodeToolbar.copyNodeId")}
    >
      <Copy className="size-4 shrink-0" aria-hidden />
      <span>{t("nodeToolbar.copyNodeId")}</span>
      <span title={nodeId} className="ml-auto max-w-36 truncate font-mono text-xs text-text-dark/70">
        {nodeId}
      </span>
    </button>
  );
});

NodeIdBadge.displayName = "NodeIdBadge";
