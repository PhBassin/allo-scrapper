// API Response types
export interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

// Request types
export interface GetReportsQuery {
  page?: string;
  pageSize?: string;
  status?: 'queued' | 'running' | 'success' | 'partial_success' | 'failed' | 'rate_limited';
  triggerType?: 'manual' | 'cron';
}
