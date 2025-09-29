# apic-mcp

A minimal MCP server for IBM API Connect SaaS with login functionality.

## Setup & Run

1. Copy the environment template and fill in your credentials:
   ```bash
   cp .env.example .env
   # Edit .env with your actual API Connect credentials
   ```

2. Install dependencies:
   ```bash
   npm i
   ```

3. Run the development server:
   ```bash
   npm run dev
   ```

## Available Tools

### platform.login

Logs in to IBM API Connect SaaS and returns token metadata.

**Input:** None (empty object)

**Output Example:**
```json
{
  "expires_in": 3600,
  "token_preview": "eyJhbGciOiJ...",
  "region": "platform-api.us-east-a.apiconnect.automation.ibm.com"
}
```

## Environment Variables

- `APIC_BASE_URL`: API Connect platform URL
- `APIC_ORG`: Your organization name
- `APIC_CLIENT_ID`: OAuth client ID
- `APIC_CLIENT_SECRET`: OAuth client secret
- `APIC_API_KEY`: API key for authentication

## Scripts

- `npm run dev`: Start development server with ts-node
- `npm run build`: Compile TypeScript to JavaScript
- `npm start`: Run compiled server
- `npm run typecheck`: Type check without emitting files
