"use client";

import { useCallback, useEffect, useRef } from 'react';

/**
 * A reload for refresh saves that waits while `paused` (the entry form is
 * open): a reload rebuilds the day the form shows and the form resets to it,
 * which would drop what is being typed. Reloads asked for meanwhile run once
 * when the form closes. The returned function keeps its identity.
 */
export function useDeferredReload(reload: () => Promise<unknown>, paused: boolean): () => void {
    const reloadRef = useRef(reload);
    reloadRef.current = reload;
    const pausedRef = useRef(paused);
    pausedRef.current = paused;
    const pending = useRef(false);

    useEffect(() => {
        if (!paused && pending.current) {
            pending.current = false;
            void reloadRef.current();
        }
    }, [paused]);

    return useCallback(() => {
        if (pausedRef.current) {
            pending.current = true;
            return;
        }
        void reloadRef.current();
    }, []);
}
