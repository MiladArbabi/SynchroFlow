import 'axios';

declare module 'axios' {
  interface AxiosRequestConfig {
    /** Set by api/axiosConfig: a request from an older session is rejected. */
    _sessionGeneration?: number;
  }
}
