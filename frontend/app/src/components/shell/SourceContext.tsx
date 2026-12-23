"use client";

import { createContext, useContext, type ReactNode } from "react";

/** `isNodeSource` for client components. */
const NodeSource = createContext(false);

export function NodeSourceProvider({ value, children }: { value: boolean; children: ReactNode }) {
  return <NodeSource value={value}>{children}</NodeSource>;
}

export const useNodeSource = (): boolean => useContext(NodeSource);
