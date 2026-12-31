# dsh-web-search-serpapi

Search with SerpApi from the built-in `web_search` tool in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). The tool keeps its name and output format. This plugin is maintained by SerpApi.

## Install

Requires DSH 0.4 (0.4.0-rc.2 or later) and Node.js 22.18 or newer to build. Build and install from GitHub without publishing to npm or approving a dependency build in DSH:

```sh
git clone https://github.com/serpapi/dsh-web-search-serpapi.git
cd dsh-web-search-serpapi
npm install
npm pack
dsh plugin --profile web add ./dsh-web-search-serpapi-0.1.0.tgz
```

Replace `web` with the profile you use and restart DSH after installing.

If DSH uses pnpm 11.28.5, you can also run `dsh plugin --profile web add github:serpapi/dsh-web-search-serpapi`. This builds the plugin during installation. If pnpm blocks the build, review the source, set the exact key pnpm reports to `true` under `allowBuilds` in the profile's `pnpm-workspace.yaml`, and rerun the command. Approving a build lets the plugin run code on your machine during installation.

## API key

Export `SERPAPI_API_KEY` where you start `dsh`, or add it to `$DSH_HOME/.env` (`~/.dsh/.env` by default). Keys are at https://serpapi.com/manage-api-key.

## Select SerpApi

Installing the plugin does not change your current search provider. In the web app, open **Plugins**, select **Web search and fetch** in the **Official** group, choose **SerpApi** under **Web search provider**, and save. For other profiles, either set `DSH_WEB_SEARCH_PROVIDER=serpapi` or edit the profile's `cordis.patch.yml`:

```yaml
- id: web
  config:
    searchProvider: serpapi
    fetchProvider: http
```

This replaces the whole `web` configuration, so keep any other values you have set there.

## Configuration

```yaml
- id: web-search-serpapi
  config:
    engine: google_light
    gl: us
    hl: en
```

| Field | Default | Meaning |
|---|---|---|
| `engine` | `search_index` | `search_index` for SerpApi's own web index, `google_light` for Google results |
| `gl` | unset | Two-letter country code |
| `hl` | unset | Language code |
| `apiKeyEnv` | `SERPAPI_API_KEY` | Name of the credential or environment variable holding the key |
| `apiKey` | unset | Literal key. Prefer `apiKeyEnv` |

Each query in a `web_search` call is one SerpApi search. Without a key, `web_search` is not offered to the model while SerpApi is selected.

## Development

```sh
npm install
npm run typecheck
npm test
```

Tests run offline.
