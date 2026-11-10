import axiosPrivate from './axios';

// Backed by userService GET/PUT /api/v1/users/me.
export interface Me {
    id: string;
    username: string;
    email: string;
    emailVerified: boolean;
    firstName: string;
    lastName: string;
    organizations: { _id: string; name: string; key: string; role: 'org_admin' | 'org_member' }[];
    projects: { id: number | string; _id: number | string; name: string; key: string; organizationId: string; role: string }[];
}

export const getMe = async (): Promise<Me> => {
    const resp = await axiosPrivate.get('/api/v1/users/me');
    return resp.data.data;
};

export const updateMe = async (p: { firstName: string; lastName: string }): Promise<Me> => {
    const resp = await axiosPrivate.put('/api/v1/users/me', p);
    return resp.data.data;
};
