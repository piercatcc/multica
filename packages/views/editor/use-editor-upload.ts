"use client";

import { useCallback } from "react";
import { toast } from "sonner";
import { api } from "@multica/core/api";
import { useFileUpload } from "@multica/core/hooks/use-file-upload";
import { useT } from "../i18n";
export function useEditorUpload() {
  const { t } = useT("editor");
  const onError = useCallback((error: Error, file: File) => {
    toast.error(t(($) => $.upload.failed, { filename: file.name, reason: error.message }));
  }, [t]);
  return useFileUpload(api, onError);
}
