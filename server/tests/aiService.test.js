jest.mock('openai', () => jest.fn());

const OpenAI = require('openai');
const { analyzeBug, chatFollowUp } = require('../services/aiService');

describe('AI provider errors', () => {
  const originalApiKey = process.env.OPENAI_API_KEY;
  const originalBaseUrl = process.env.OPENAI_BASE_URL;
  const originalModel = process.env.OPENAI_MODEL;
  const logError = jest.spyOn(console, 'error').mockImplementation(() => {});

  afterAll(() => {
    logError.mockRestore();
    restoreEnv('OPENAI_API_KEY', originalApiKey);
    restoreEnv('OPENAI_BASE_URL', originalBaseUrl);
    restoreEnv('OPENAI_MODEL', originalModel);
  });

  beforeEach(() => {
    process.env.OPENAI_API_KEY = 'test-api-key';
    delete process.env.OPENAI_BASE_URL;
    delete process.env.OPENAI_MODEL;
    OpenAI.mockReset();
    logError.mockClear();
  });

  test('uses a Gemini model by default for the Gemini OpenAI-compatible endpoint', async () => {
    const createCompletion = jest.fn().mockResolvedValue({
      choices: [{ message: { content: '{"summary":"Gemini analysis"}' } }]
    });
    OpenAI.mockImplementation(() => ({
      chat: { completions: { create: createCompletion } }
    }));
    process.env.OPENAI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/';

    const result = await analyzeBug({
      language: 'JavaScript',
      errorInput: 'TypeError: example'
    });

    expect(createCompletion).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gemini-3.5-flash-lite' })
    );
    expect(result.summary).toBe('Gemini analysis');
  });

  test('configures retries for transient failures and logs provider diagnostics', async () => {
    const providerError = Object.assign(new Error('503 status code (no body)'), {
      status: 503,
      code: 'service_unavailable',
      request_id: 'req_test123'
    });
    OpenAI.mockImplementation(() => ({
      chat: {
        completions: {
          create: jest.fn().mockRejectedValue(providerError)
        }
      }
    }));

    const result = await analyzeBug({
      language: 'JavaScript',
      errorInput: 'TypeError: example'
    });

    expect(OpenAI).toHaveBeenCalledWith(expect.objectContaining({ maxRetries: 4 }));
    expect(result.whatWentWrong).toContain('503 status code');
    expect(logError).toHaveBeenCalledWith('AI API Call Error:', {
      message: providerError.message,
      status: 503,
      code: 'service_unavailable',
      requestId: 'req_test123'
    });
  });

  test('returns a follow-up reply and includes the original code and diagnosis in context', async () => {
    const createCompletion = jest.fn().mockResolvedValue({
      choices: [{ message: { content: '{"message":"Check for null before reading the property."}' } }]
    });
    OpenAI.mockImplementation(() => ({
      chat: { completions: { create: createCompletion } }
    }));

    const reply = await chatFollowUp({
      language: 'JavaScript',
      code: 'value.name',
      originalAnalysis: {
        summary: 'A null value is accessed',
        rootCause: 'value is null'
      },
      chatHistory: [{ role: 'user', message: 'What is null?' }],
      userMessage: 'How do I fix it?'
    });

    expect(reply).toBe('Check for null before reading the property.');
    expect(createCompletion).toHaveBeenCalledWith(expect.objectContaining({
      messages: expect.arrayContaining([
        expect.objectContaining({ role: 'user', content: expect.stringContaining('"originalCodeOrError":"value.name"') }),
        { role: 'user', content: 'What is null?' },
        { role: 'user', content: 'How do I fix it?' }
      ])
    }));
  });

  function restoreEnv(name, value) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
});
