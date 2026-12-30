"use client";

import { Suspense, useEffect, useRef } from "react";
import { useSearchParams } from "next/navigation";

function RecordLink({ parameter, onOpen }: { parameter: string; onOpen: (id: string) => void }) {
  const params = useSearchParams();
  const value = params.get(parameter) || "";
  const open = useRef(onOpen);
  useEffect(() => { open.current = onOpen; }, [onOpen]);
  useEffect(() => {
    if (/^[a-f\d]{24}$/i.test(value)) open.current(value);
  }, [value]);
  return null;
}

/** Opens a record after client routing, including links into a mounted page. */
export default function ActionRecordLink(props: { parameter: string; onOpen: (id: string) => void }) {
  return <Suspense fallback={null}><RecordLink {...props} /></Suspense>;
}
