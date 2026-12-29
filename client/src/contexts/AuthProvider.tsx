import { useState, useEffect } from 'react';
import type { ReactNode } from 'react';
import apiClient, { ApiError } from '../api/core';
import { AuthContext, type User } from './AuthContext';

// Upper bound on the Session check: with no answer by then it ends, keeping the
// user, instead of leaving the LoadingScreen up indefinitely.
const SESSION_CHECK_TIMEOUT_MS = 10_000;

function readStoredUser(): User | null {
    const savedUser = localStorage.getItem('user');
    return savedUser ? JSON.parse(savedUser) : null;
}

/** The stored user, or `current` when the stored JSON is corrupt. */
function rereadStoredUser(current: User | null): User | null {
    try {
        return readStoredUser();
    } catch {
        return current;
    }
}

interface AuthProviderProps {
    children: ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
    // The user stored by an earlier visit, as read on mount: the one that the
    // Session check validates, whoever logs in or out afterwards.
    const [initialUser] = useState(readStoredUser);
    const [user, setUser] = useState(initialUser);
    // Nothing to validate without a stored user: the Session check is only
    // pending when a `localStorage` user awaits confirmation by /auth/me.
    const [sessionChecked, setSessionChecked] = useState(initialUser === null);

    useEffect(() => {
        localStorage.removeItem('token');
        sessionStorage.removeItem('auth:expired');
    }, []);

    useEffect(() => {
        let cancelled = false;
        const controller = new AbortController();
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        async function validateSession() {
            timeoutId = setTimeout(() => controller.abort(), SESSION_CHECK_TIMEOUT_MS);
            let refused = false;
            try {
                await apiClient.get('/auth/me', undefined, {
                    silentUnauthorized: true,
                    signal: controller.signal,
                });
            } catch (error) {
                // Only a definitive 401 ends the session. On anything else
                // (network, 429, 5xx, time limit) the user is kept: the server
                // still checks every later API call.
                refused = error instanceof ApiError && error.status === 401;
            } finally {
                clearTimeout(timeoutId);
            }
            if (cancelled) return;

            if (refused) {
                setUser(null);
                localStorage.removeItem('user');
            } else {
                // Not the /auth/me body, which only carries { id, username }: a
                // refresh stores the full, up-to-date user, even when the check
                // fails afterwards.
                setUser(rereadStoredUser(initialUser));
            }
            setSessionChecked(true);
        }
        if (initialUser) {
            validateSession();
        }
        return () => {
            cancelled = true;
            clearTimeout(timeoutId);
            controller.abort();
        };
    }, [initialUser]);

    const isSessionLoading = !sessionChecked;
    const isAuthenticated = sessionChecked ? !!user : false;
    const isAdmin = user?.role_name === 'admin' && user?.is_system_role === true;

    const hasPermission = (permission: string): boolean => {
        if (!user) return false;
        if (isAdmin) return true;
        return user.permissions.includes(permission as never);
    };

    useEffect(() => {
        if (user) {
            localStorage.setItem('user', JSON.stringify(user));
        } else {
            localStorage.removeItem('user');
        }
    }, [user]);

    const login = (newUser: User) => {
        setUser(newUser);
    };

    const logout = async () => {
        try {
            const csrfToken = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]*)/)?.[1];
            const headers: Record<string, string> = { 'Content-Type': 'application/json' };
            if (csrfToken) {
                headers['X-CSRF-Token'] = csrfToken;
            }
            await fetch('/api/auth/logout', {
                method: 'POST',
                credentials: 'include',
                headers,
            });
        } catch {
            // Ignore network errors during logout
        }

        setUser(null);
    };

    return (
        <AuthContext.Provider value={{ isAuthenticated, isSessionLoading, user, isAdmin, hasPermission, login, logout }}>
            {children}
        </AuthContext.Provider>
    );
};
