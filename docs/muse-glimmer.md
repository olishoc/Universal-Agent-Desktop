# Muse Glimmer 1.5 in Universal Agent Desktop

UAD is a Pi client, not an inference server. For the ROG Flow Z13 I use [these Windows HIP patches](https://github.com/olishoc/Muse-Glimmer-1.5-8060s-Optimisation) on top of [franzmoca's Muse extension](https://github.com/franzmoca/muse-glimmer-gufo-extension) for [Gufo](https://github.com/gufo-org/gufo). The model and DFlash-2 assistant are separate downloads. No weights or Windows runtime are included here.

## Connect an existing server

1. Start Gufo using the [Windows build instructions](https://github.com/olishoc/Muse-Glimmer-1.5-8060s-Optimisation/blob/main/BUILD-WINDOWS.md). For example, in a Windows command prompt with `MODEL_DIR` set to the model directory:

   ```bat
   gufo.exe serve llm --model "%MODEL_DIR%" --dflash-model "%MODEL_DIR%\assistant" --speculative dflash2 --served-model-name muse-glimmer --host 127.0.0.1 --port 18422 --context 32768 --sessions 1 --cache-ram-bytes off
   ```

2. From the environment running Pi, check `http://127.0.0.1:18422/v1/models`. Windows and WSL do not always share localhost. Use the Windows backend for a Windows loopback-only server if WSL cannot reach it. Do not expose an unauthenticated server to the LAN.
3. In **Settings → Models**, set port **18422**, context **32768** and choose **Discover**. Select Muse and start in **Chat**. Discovery connects to an existing server; it does not create the named profiles below.

## Optional named Pi profiles

To use the Muse-specific Auto policy, merge the `swift` entry below into the `providers` object of the active Pi environment's `~/.pi/agent/models.json`. This example assumes the loopback server above. **If `swift` already exists, keep its connection and authentication settings** and append only model entries that your existing endpoint serves. Do not redirect a shared Qwen provider to a Muse-only server. The dummy API key is only for the unauthenticated loopback example.

```json
{
  "providers": {
    "swift": {
      "baseUrl": "http://127.0.0.1:18422/v1",
      "api": "openai-completions",
      "apiKey": "local-only",
      "compat": {
        "supportsStore": false,
        "supportsDeveloperRole": false,
        "supportsReasoningEffort": false,
        "maxTokensField": "max_tokens"
      },
      "models": [
        {
          "id": "muse-glimmer",
          "name": "Muse Glimmer 1.5 · Solo",
          "reasoning": true,
          "input": ["text"],
          "contextWindow": 32768,
          "maxTokens": 16384,
          "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 },
          "samplingParams": {
            "temperature": 1,
            "top_p": 0.95,
            "top_k": 64,
            "reasoning_effort": "low"
          },
          "samplingParamsByThinkingLevel": {
            "off": { "reasoning_effort": "off", "temperature": 0 },
            "minimal": { "reasoning_effort": "low", "temperature": 0 },
            "low": { "reasoning_effort": "low" },
            "medium": { "reasoning_effort": "medium" },
            "high": { "reasoning_effort": "high" },
            "xhigh": { "reasoning_effort": "xhigh" }
          }
        }
      ]
    }
  }
}
```

Reload the backend and search for **Muse Glimmer**. Auto starts simple prompts at Low, coding tasks at Medium and harder tasks at High. It can raise effort after repeated tool failures. Changing effort can invalidate the cached prompt prefix, so the policy avoids toggling it each step. Manual effort stays manual. Speed presets do not silently switch between Qwen and Muse or between session capacities.

For Team, configure a server with `--served-model-name muse-glimmer-team --sessions 4 --context 32768` and match the model ID and display name. Use a router that actually serves both IDs if you want both available at once. Leave `MUSE_BATCH_TREE=0`; multiple sessions currently use the conservative chain fallback. A 256K Solo context is a configuration option, not a guarantee that it fits your machine. Match the advertised context to what your server has allocated.

**Load / Unload** requires the optional external WSL helper at `~/swift-local/power.py` implementing `<model-id> load|unload`. It is not installed by UAD. Without that helper, start and stop Gufo yourself. Do not install untrusted launcher scripts. The local test setup used a separate authenticated bridge, not the standalone loopback example.
