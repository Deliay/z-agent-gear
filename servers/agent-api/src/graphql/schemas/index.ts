import { authTypeDefs } from './auth.js';
import { providerTypeDefs } from './provider.js';
import { modelTypeDefs } from './model.js';
import { controllerTypeDefs } from './controller.js';
import { workingDirectoryTypeDefs } from './working-directory.js';
import { sessionTypeDefs } from './session.js';
import { gatewayTypeDefs } from './gateway.js';
import { todoTypeDefs } from './todo.js';
import { mcpServerTypeDefs } from './mcp-server.js';
import { githubTypeDefs } from './github.js';
import { workflowTypeDefs } from './workflow.js';
import { homeTypeDefs } from './home.js';
import { settingsTypeDefs } from './settings.js';
import { billingTypeDefs } from './billing.js';
import { cloudHostTypeDefs } from './cloud-host.js';
import { cloudStorageTypeDefs } from './cloud-storage.js';
import { workspaceTypeDefs } from './workspace.js';
import { valutTypeDefs } from './valut.js';
import { customMcpTypeDefs } from './custom-mcp.js';
import { customToolTypeDefs } from './custom-tool.js';
import { knowledgeBaseTypeDefs } from './knowledge-base.js';
import { botTypeDefs } from './bot.js';
import { workgroupTypeDefs } from './workgroup.js';
import { notificationTypeDefs } from './notification.js';
import { imIntegrationTypeDefs } from './im-integration.js';
import { patTypeDefs } from './pat.js';
import { resourceScopeTypeDefs } from './resource-scope.js';
import { automationTypeDefs } from './automation.js';

const baseTypeDefs = `#graphql
  type Query

  type Mutation
`;

export const typeDefs = [baseTypeDefs, authTypeDefs, providerTypeDefs, modelTypeDefs, controllerTypeDefs, workingDirectoryTypeDefs, sessionTypeDefs, gatewayTypeDefs, resourceScopeTypeDefs, todoTypeDefs, mcpServerTypeDefs, githubTypeDefs, workflowTypeDefs, homeTypeDefs, billingTypeDefs, cloudHostTypeDefs, cloudStorageTypeDefs, workspaceTypeDefs, valutTypeDefs, customMcpTypeDefs, customToolTypeDefs, knowledgeBaseTypeDefs, botTypeDefs, workgroupTypeDefs, patTypeDefs, notificationTypeDefs, imIntegrationTypeDefs, settingsTypeDefs, automationTypeDefs];
