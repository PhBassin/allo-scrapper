import { createContext } from 'react';
import type { PermissionName } from '../types/role';

export interface User {
    id: number;
    username: string;
    role_id: number;
    role_name: string;
    is_system_role: boolean;
    permissions: PermissionName[];
}

interface AuthContextType {
    isAuthenticated: boolean;
    /**
     * True while the stored user is being validated against `/api/auth/me`
     * (the Session check). Guards must not decide while it is true.
     */
    isSessionLoading: boolean;
    user: User | null;
    isAdmin: boolean;
    hasPermission: (permission: PermissionName) => boolean;
    login: (user: User) => void;
    logout: () => void;
}

export const AuthContext = createContext<AuthContextType>({
    isAuthenticated: false,
    isSessionLoading: false,
    user: null,
    isAdmin: false,
    hasPermission: () => false,
    login: () => { },
    logout: () => { },
});
