import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import fetch from "node-fetch";
import dotenv from "dotenv";
import FormData from "form-data";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";

// Load environment variables
dotenv.config();

// Promisify exec for async CLI execution
const execAsync = promisify(exec);

// Helper to get environment variable or throw if missing
function getEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

// Get API Connect configuration
const APIC_BASE_URL = getEnv("APIC_BASE_URL");
const APIC_ORG = getEnv("APIC_ORG");
const APIC_CLIENT_ID = getEnv("APIC_CLIENT_ID");
const APIC_CLIENT_SECRET = getEnv("APIC_CLIENT_SECRET");
const APIC_API_KEY = getEnv("APIC_API_KEY");

// Governance service configuration (optional)
const GOVERNANCE_ENDPOINT = process.env.GOV_ENDPOINT || "https://platform-api.us-east-a.apiconnect.automation.ibm.com/governance";
const GOVERNANCE_CLIENT_ID = process.env.GOV_CLIENT_ID || "";
const GOVERNANCE_CLIENT_SECRET = process.env.GOV_CLIENT_SECRET || "";

// Login function with retry logic
async function login(): Promise<{ access_token: string; expires_in: number }> {
  const url = `${APIC_BASE_URL}/api/token`;
  const body = {
    api_key: APIC_API_KEY,
    grant_type: "api_key",
    client_id: APIC_CLIENT_ID,
    client_secret: APIC_CLIENT_SECRET,
  };

  let lastError: Error | null = null;
  
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const errorText = await response.text();
        const error = new Error(`HTTP ${response.status}: ${errorText}`);
        
        // Retry on 429 or 5xx errors
        if (response.status === 429 || response.status >= 500) {
          if (attempt === 0) {
            const delay = 500 + Math.random() * 300; // 500-800ms jitter
            await new Promise(resolve => setTimeout(resolve, delay));
            lastError = error;
            continue;
          }
        }
        
        throw error;
      }

      const data = await response.json() as { access_token: string; expires_in: number };
      return data;
    } catch (error) {
      lastError = error as Error;
      if (attempt === 1) {
        throw lastError;
      }
    }
  }
  
  throw lastError || new Error("Login failed");
}

// Draft list function
async function listDrafts(accessToken: string): Promise<any[]> {
  const url = `${APIC_BASE_URL}/api/orgs/${APIC_ORG}/drafts`;
  console.error(`Making request to: ${url}`);
  
  let lastError: Error | null = null;
  
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        method: "GET",
        headers: {
          "Authorization": `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
      });

      if (!response.ok) {
        const errorText = await response.text();
        const error = new Error(`HTTP ${response.status}: ${errorText}`);
        
        // Retry on 429 or 5xx errors
        if (response.status === 429 || response.status >= 500) {
          if (attempt === 0) {
            const delay = 500 + Math.random() * 300; // 500-800ms jitter
            await new Promise(resolve => setTimeout(resolve, delay));
            lastError = error;
            continue;
          }
        }
        
        throw error;
      }

      const data = await response.json() as any;
      console.error(`Draft list API response keys: ${Object.keys(data)}`);
      console.error(`draft_apis exists: ${!!data.draft_apis}`);
      console.error(`draft_apis is array: ${Array.isArray(data.draft_apis)}`);
      if (data.draft_apis) {
        console.error(`draft_apis length: ${data.draft_apis.length}`);
      }
      
      // Handle different possible response structures
      if (Array.isArray(data)) {
        console.error(`Returning array data with ${data.length} items`);
        return data;
      } else if (data.draft_apis && Array.isArray(data.draft_apis)) {
        console.error(`Returning draft_apis with ${data.draft_apis.length} items`);
        return data.draft_apis;
      } else if (data.draft_products && Array.isArray(data.draft_products)) {
        console.error(`Returning draft_products with ${data.draft_products.length} items`);
        return data.draft_products;
      } else if (data.results && Array.isArray(data.results)) {
        console.error(`Returning results with ${data.results.length} items`);
        return data.results;
      } else if (data.drafts && Array.isArray(data.drafts)) {
        console.error(`Returning drafts with ${data.drafts.length} items`);
        return data.drafts;
      } else {
        console.error(`Unexpected response structure. Keys: ${Object.keys(data)}`);
        return [];
      }
    } catch (error) {
      lastError = error as Error;
      if (attempt === 1) {
        throw lastError;
      }
    }
  }
  
  throw lastError || new Error("Failed to list drafts");
}

// Fetch YAML from GitHub
async function fetchYamlFromGitHub(githubUrl: string): Promise<string> {
  // Parse GitHub URL to extract owner, repo, path, and branch
  const githubRegex = /^https:\/\/github\.com\/([^\/]+)\/([^\/]+)\/(?:blob\/([^\/]+)\/)?(.+)$/;
  const match = githubUrl.match(githubRegex);
  
  if (!match) {
    throw new Error("Invalid GitHub URL format. Expected: https://github.com/owner/repo/blob/branch/path/to/file.yaml");
  }
  
  const [, owner, repo, branch = "main", path] = match;
  
  // Use GitHub API to fetch the raw file content
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${path}${branch !== "main" ? `?ref=${branch}` : ""}`;
  
  console.error(`Fetching YAML from GitHub API: ${apiUrl}`);
  
  const response = await fetch(apiUrl, {
    headers: {
      "Accept": "application/vnd.github.v3+json",
      "User-Agent": "apic-mcp-server"
    }
  });
  
  if (!response.ok) {
    throw new Error(`Failed to fetch from GitHub: ${response.status} ${response.statusText}`);
  }
  
  const data = await response.json() as any;
  
  if (!data.content) {
    throw new Error("No content found in GitHub response");
  }
  
  // Decode base64 content
  const yamlContent = Buffer.from(data.content, 'base64').toString('utf-8');
  console.error(`Successfully fetched YAML content (${yamlContent.length} characters)`);
  
  return yamlContent;
}

// Create draft API using CLI approach (more reliable)
async function createDraftApi(accessToken: string, yamlContent: string, apiName?: string, apiVersion?: string): Promise<any> {
  // Try to extract name and version from YAML if not provided
  let finalApiName = apiName;
  let finalApiVersion = apiVersion;
  
  if (!finalApiName || !finalApiVersion) {
    try {
      // Simple YAML parsing to extract info field
      const infoMatch = yamlContent.match(/info:\s*\n\s*title:\s*["']?([^"'\n]+)["']?\s*\n\s*version:\s*["']?([^"'\n]+)["']?/);
      if (infoMatch) {
        finalApiName = finalApiName || infoMatch[1].trim();
        finalApiVersion = finalApiVersion || infoMatch[2].trim();
      }
    } catch (error) {
      console.error("Could not parse YAML for name/version:", error);
    }
  }
  
  // Use defaults if still not found
  finalApiName = finalApiName || "imported-api";
  finalApiVersion = finalApiVersion || "1.0.0";
  
  console.error(`Creating draft API using CLI: ${finalApiName} v${finalApiVersion}`);
  
  // Create a temporary file for the YAML content
  const tempDir = path.join(process.cwd(), 'temp');
  if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
  }
  
  const tempFileName = `${finalApiName}_${finalApiVersion}.yaml`;
  const tempFilePath = path.join(tempDir, tempFileName);
  
  try {
    // Write YAML content to temporary file
    fs.writeFileSync(tempFilePath, yamlContent, 'utf8');
    console.error(`Created temporary file: ${tempFilePath}`);
    
    // Use CLI command like the working example
    const server = "https://api-manager.us-east-a.apiconnect.automation.ibm.com";
    const org = "api-connect-saas-isoa";
    
    // Skip login for now - assume already logged in or use API key directly
    console.error(`Skipping login step - using API key directly in create command`);
    
    // Create draft API using CLI with timeout
    const apicPath = "/Users/bryonkataoka/Downloads/apic";
    const createCmd = `${apicPath} draft-apis:create --server ${server} --org ${org} ${tempFilePath}`;
    console.error(`Running create command: ${createCmd}`);
    
    const { stdout, stderr } = await Promise.race([
      execAsync(createCmd),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Create timeout')), 60000))
    ]) as { stdout: string; stderr: string };
    console.error(`Create stdout: ${stdout}`);
    if (stderr) console.error(`Create stderr: ${stderr}`);
    
    // Parse the output to extract the created API info
    const result = {
      success: true,
      message: `Draft API created successfully: ${finalApiName} v${finalApiVersion}`,
      output: stdout,
      apiName: finalApiName,
      apiVersion: finalApiVersion
    };
    
    return result;
    
  } finally {
    // Clean up temporary file
    try {
      if (fs.existsSync(tempFilePath)) {
        fs.unlinkSync(tempFilePath);
        console.error(`Cleaned up temporary file: ${tempFilePath}`);
      }
    } catch (cleanupError) {
      console.error(`Failed to clean up temporary file: ${cleanupError}`);
    }
  }
}

// Governance service login function
async function governanceLogin(): Promise<{ access_token: string; expires_in: number }> {
  const url = `${GOVERNANCE_ENDPOINT}/api/token`;
  const body = {
    grant_type: "client_credentials",
    client_id: GOVERNANCE_CLIENT_ID,
    client_secret: GOVERNANCE_CLIENT_SECRET,
  };

  let lastError: Error | null = null;
  
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const errorText = await response.text();
        const error = new Error(`HTTP ${response.status}: ${errorText}`);
        
        // Retry on 429 or 5xx errors
        if (response.status === 429 || response.status >= 500) {
          if (attempt === 0) {
            const delay = 500 + Math.random() * 300; // 500-800ms jitter
            await new Promise(resolve => setTimeout(resolve, delay));
            lastError = error;
            continue;
          }
        }
        
        throw error;
      }

      const data = await response.json() as { access_token: string; expires_in: number };
      return data;
    } catch (error) {
      lastError = error as Error;
      if (attempt === 1) {
        throw lastError;
      }
    }
  }
  
  throw lastError || new Error("Governance login failed");
}

// Governance scan function using the correct governance API endpoint
async function runGovernanceScan(accessToken: string, draftId: string, ruleSet: string = "owasp"): Promise<any> {
  console.error(`Starting governance scan for draft: ${draftId} with rule set: ${ruleSet}`);
  
  try {
    // First, get the draft API details to include in the validation request
    const draftUrl = `${APIC_BASE_URL}/api/orgs/${APIC_ORG}/drafts/draft-apis/${draftId}`;
    console.error(`Fetching draft API details from: ${draftUrl}`);
    
    const draftResponse = await fetch(draftUrl, {
      method: "GET",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Accept": "application/json",
      },
    });

    if (!draftResponse.ok) {
      throw new Error(`Failed to fetch draft API: ${draftResponse.status} ${draftResponse.statusText}`);
    }

    const draftData = await draftResponse.json() as any;
    console.error(`Retrieved draft API: ${draftData.name} v${draftData.version}`);
    
    // Now use the correct governance API endpoint
    const governanceUrl = `${GOVERNANCE_ENDPOINT}/orgs/${APIC_ORG}/validate?rulesets=${ruleSet}`;
    console.error(`Calling governance API: ${governanceUrl}`);
    
    // Prepare the request body with the API definition
    const requestBody = {
      api: {
        id: draftData.id,
        name: draftData.name,
        version: draftData.version,
        api_type: draftData.api_type,
        document_specification: draftData.document_specification,
        gateway_type: draftData.gateway_type,
        enforced: draftData.enforced,
        // Include the full API definition if available
        definition: draftData.definition || draftData
      },
      draft_id: draftId,
      org_id: APIC_ORG
    };
    
    const governanceResponse = await fetch(governanceUrl, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Accept": "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody),
    });

    if (!governanceResponse.ok) {
      const errorText = await governanceResponse.text();
      console.error(`Governance API error: ${governanceResponse.status} ${errorText}`);
      
      // If the governance API fails, fall back to basic validation
      return await performBasicValidation(draftData, draftId, ruleSet);
    }

    const governanceData = await governanceResponse.json() as any;
    console.error(`Governance API response:`, JSON.stringify(governanceData, null, 2));
    
    return {
      status: "completed",
      draft_id: draftId,
      draft_name: draftData.name,
      draft_version: draftData.version,
      rule_set: ruleSet,
      scan_type: "owasp_security",
      governance_results: governanceData,
      violations: governanceData.violations || governanceData.issues || [],
      summary: {
        total_violations: (governanceData.violations || governanceData.issues || []).length,
        critical_violations: (governanceData.violations || governanceData.issues || []).filter((v: any) => v.severity === "critical").length,
        high_violations: (governanceData.violations || governanceData.issues || []).filter((v: any) => v.severity === "high").length,
        medium_violations: (governanceData.violations || governanceData.issues || []).filter((v: any) => v.severity === "medium").length,
        low_violations: (governanceData.violations || governanceData.issues || []).filter((v: any) => v.severity === "low").length,
        scan_timestamp: new Date().toISOString()
      }
    };
    
  } catch (error) {
    console.error(`Error in governance scan:`, error);
    return {
      status: "error",
      draft_id: draftId,
      rule_set: ruleSet,
      error: error instanceof Error ? error.message : String(error),
      note: "Governance scanning failed. Check your API Connect configuration and governance service availability."
    };
  }
}

// Fallback function for basic validation when governance API is not available
async function performBasicValidation(draftData: any, draftId: string, ruleSet: string): Promise<any> {
  console.error(`Performing basic validation for draft: ${draftId}`);
  
  const violations = [];
  
  // Basic OWASP-style validation checks
  if (draftData.document_specification === "openapi2") {
    violations.push({
      rule_id: "OWASP-001",
      severity: "medium",
      message: "OpenAPI 2.0 specification detected. Consider upgrading to OpenAPI 3.0 for better security features.",
      location: "specification_version",
      recommendation: "Upgrade to OpenAPI 3.0 specification"
    });
  }
  
  if (draftData.api_type === "rest" && !draftData.enforced) {
    violations.push({
      rule_id: "OWASP-002", 
      severity: "high",
      message: "API is not enforced. Unenforced APIs may not have proper security policies applied.",
      location: "enforcement",
      recommendation: "Enable API enforcement to apply security policies"
    });
  }
  
  if (draftData.gateway_type === "datapower-api-gateway") {
    violations.push({
      rule_id: "OWASP-003",
      severity: "low", 
      message: "DataPower gateway detected. Ensure proper security policies are configured.",
      location: "gateway_type",
      recommendation: "Review DataPower security policy configuration"
    });
  }
  
  return {
    status: "completed_basic",
    draft_id: draftId,
    draft_name: draftData.name,
    draft_version: draftData.version,
    rule_set: ruleSet,
    scan_type: "basic_owasp_security",
    violations: violations,
    summary: {
      total_violations: violations.length,
      critical_violations: violations.filter(v => v.severity === "critical").length,
      high_violations: violations.filter(v => v.severity === "high").length,
      medium_violations: violations.filter(v => v.severity === "medium").length,
      low_violations: violations.filter(v => v.severity === "low").length,
      scan_timestamp: new Date().toISOString()
    },
    note: "Basic validation performed. Full governance API was not available."
  };
}

// Create MCP server
const server = new Server(
  {
    name: "apic-mcp",
    version: "0.1.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// List tools handler
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "platform.login",
        description: "Log in to IBM API Connect SaaS and return token metadata.",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      {
        name: "platform.draft_list",
        description: "List all Drafts in the API Connect organization.",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      {
        name: "platform.governance_scan",
        description: "Run governance rules (OWASP security scan) on a specific Draft API.",
        inputSchema: {
          type: "object",
          properties: {
            draft_id: {
              type: "string",
              description: "The ID of the draft API to scan",
            },
            rule_set: {
              type: "string",
              description: "The rule set to use (default: 'owasp')",
              default: "owasp",
            },
          },
          required: ["draft_id"],
        },
      },
      {
        name: "platform.draft_import",
        description: "Import an API YAML from GitHub into API Connect as a draft API.",
        inputSchema: {
          type: "object",
          properties: {
            github_url: {
              type: "string",
              description: "GitHub URL to the YAML file (e.g., https://github.com/owner/repo/blob/branch/path/to/api.yaml)",
            },
            api_name: {
              type: "string",
              description: "Custom name for the API (optional, will be extracted from YAML if not provided)",
            },
            api_version: {
              type: "string",
              description: "Custom version for the API (optional, will be extracted from YAML if not provided)",
            },
          },
          required: ["github_url"],
        },
      },
    ],
  };
});

// Call tool handler
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name === "platform.login") {
    try {
      const { access_token, expires_in } = await login();
      
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              expires_in,
              token_preview: access_token.slice(0, 12) + "…",
              region: new URL(APIC_BASE_URL).hostname,
            }, null, 2),
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
        isError: true,
      };
    }
  }
  
  if (request.params.name === "platform.draft_list") {
    try {
      // First login to get access token
      const { access_token } = await login();
      
      // Then list drafts
      const drafts = await listDrafts(access_token);
      console.error(`listDrafts returned: ${JSON.stringify(drafts, null, 2)}`);
      
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              count: drafts.length,
              drafts: drafts.map(draft => ({
                id: draft.id,
                name: draft.name,
                title: draft.title,
                version: draft.version,
                api_type: draft.api_type,
                gateway_type: draft.gateway_type,
                oai_version: draft.oai_version,
                document_specification: draft.document_specification,
                enforced: draft.enforced,
                created_at: draft.created_at,
                updated_at: draft.updated_at,
                url: draft.url,
              })),
            }, null, 2),
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
        isError: true,
      };
    }
  }
  
  if (request.params.name === "platform.governance_scan") {
    try {
      // First login to get access token
      const { access_token } = await login();
      
      // Get parameters
      const draftId = request.params.arguments?.draft_id as string;
      const ruleSet = (request.params.arguments?.rule_set as string) || "owasp";
      
      if (!draftId) {
        return {
          content: [
            {
              type: "text",
              text: "Error: draft_id parameter is required",
            },
          ],
          isError: true,
        };
      }
      
      // Run governance scan
      const scanResult = await runGovernanceScan(access_token, draftId, ruleSet);
      
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              draft_id: draftId,
              rule_set: ruleSet,
              scan_status: scanResult.status || "completed",
              scan_results: scanResult.results || scanResult,
              violations: scanResult.violations || [],
              summary: {
                total_violations: scanResult.violations?.length || 0,
                critical_violations: scanResult.violations?.filter((v: any) => v.severity === "critical")?.length || 0,
                high_violations: scanResult.violations?.filter((v: any) => v.severity === "high")?.length || 0,
                medium_violations: scanResult.violations?.filter((v: any) => v.severity === "medium")?.length || 0,
                low_violations: scanResult.violations?.filter((v: any) => v.severity === "low")?.length || 0,
              },
            }, null, 2),
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
        isError: true,
      };
    }
  }
  
  if (request.params.name === "platform.draft_import") {
    try {
      // First login to get access token
      const { access_token } = await login();
      
      // Get parameters
      const githubUrl = request.params.arguments?.github_url as string;
      const apiName = request.params.arguments?.api_name as string;
      const apiVersion = request.params.arguments?.api_version as string;
      
      if (!githubUrl) {
        return {
          content: [
            {
              type: "text",
              text: "Error: github_url parameter is required",
            },
          ],
          isError: true,
        };
      }
      
      // Fetch YAML from GitHub
      const yamlContent = await fetchYamlFromGitHub(githubUrl);
      
      // Create draft API in API Connect
      const draftApi = await createDraftApi(access_token, yamlContent, apiName, apiVersion);
      
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              status: "success",
              message: "API successfully imported from GitHub",
              github_url: githubUrl,
              draft_api: {
                id: draftApi.id,
                name: draftApi.name,
                version: draftApi.version,
                title: draftApi.title,
                api_type: draftApi.api_type,
                document_specification: draftApi.document_specification,
                gateway_type: draftApi.gateway_type,
                enforced: draftApi.enforced,
                created_at: draftApi.created_at,
                url: draftApi.url
              },
              yaml_info: {
                content_length: yamlContent.length,
                extracted_name: apiName || "from_yaml",
                extracted_version: apiVersion || "from_yaml"
              }
            }, null, 2),
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
        isError: true,
      };
    }
  }
  
  throw new Error(`Unknown tool: ${request.params.name}`);
});

// Start the server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("apic-mcp ready");
}

main().catch(console.error);
