// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import { createContext, useContext } from "react";
import { Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

export const VideoAgentRequestContext = createContext<((nodeId: string) => void) | null>(null);

interface VideoAgentButtonProps {
  nodeId: string;
  disabled?: boolean;
  onOpen?: () => void;
}

export function VideoAgentButton({ nodeId, disabled, onOpen }: VideoAgentButtonProps) {
  const askAgent = useContext(VideoAgentRequestContext);
  const { t } = useTranslation();
  if (!askAgent) return null;

  return (
    <button
      type="button"
      className="tap-button nodrag inline-flex w-fit shrink-0 items-center gap-1.5"
      disabled={disabled}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        askAgent(nodeId);
        onOpen?.();
      }}
    >
      <Sparkles className="size-3.5" aria-hidden="true" />
      {t("node.videoNode.askAgent")}
    </button>
  );
}
