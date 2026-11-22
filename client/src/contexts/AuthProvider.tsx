import { useState, useEffect } from 'react';
import type { ReactNode } from 'react';
import { AuthContext, type User } from './AuthContext';

// Upper bound on the Session check: an /auth/me that never answers ends it
// as a failure instead of keeping the LoadingScreen up indefinitely.
const SESSION_CHECK_TIMEOUT_MS = 10_000;

interface AuthProviderProps {
    children: ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
    const [user, setUser] = useState<User | null>(() => {
        const savedUser = localStorage.getItem('user');
        return savedUser ? JSON.parse(savedUser) : null;
    });
    // Nothing to validate without a stored user: the Session check is only
    // pending when a `localStorage` user awaits confirmation by /auth/me.
    const [sessionChecked, setSessionChecked] = useState(() => user === null);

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
            try {
                const csrfToken = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]*)/)?.[1];
                const headers: Record<string, string> = {};
                if (csrfToken) {
                    headers['X-CSRF-Token'] = csrfToken;
                }
                const res = await fetch('/api/auth/me', {
                    method: 'GET',
                    credentials: 'include',
                    headers,
                    signal: controller.signal,
                });
                if (!res.ok) {
                    if (!cancelled) {
                        setUser(null);
                        localStorage.removeItem('user');
                    }
                }
            } catch {
                if (!cancelled) {
                    setUser(null);
                    localStorage.removeItem('user');
                }
            } finally {
                clearTimeout(timeoutId);
                if (!cancelled) {
                    setSessionChecked(true);
                }
            }
        }
        if (user) {
            validateSession();
        }
        return () => {
            cancelled = true;
            clearTimeout(timeoutId);
            controller.abort();
        };
    }, []);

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
