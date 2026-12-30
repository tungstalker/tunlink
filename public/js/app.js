async function askAiBusWithRetry(url, options, maxAttempts = 3, delay = 500) {
    let attempt = 0;
    while (attempt < maxAttempts) {
        try {
            attempt++;
            const response = await fetch(url, options);
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }
            return await response.json();
        } catch (error) {
            console.error(`Attempt ${attempt} failed for /api/ai-bus/ask with error:`, error);
            if (attempt >= maxAttempts) {
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }
}
