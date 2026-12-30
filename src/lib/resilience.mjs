module.exports = {
  withRetry: (fn, opts) => {
    // Hàm retry logic
  },
  circuitBreaker: (name, fn) => {
    // Hàm circuit breaker logic
  },
  deadLetterPush: (record) => {
    // Hàm ghi lỗi vào dead-letter.json
  },
  safeFetch: (url, init, opts) => {
    // Hàm fetch với timeout và retry logic
  }
};