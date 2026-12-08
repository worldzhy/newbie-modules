import { Injectable, OnModuleInit } from "@nestjs/common";
import { LlmScopeCatalog, type LlmScopeDefinition } from "@modules/llm/management/llm-scope-catalog.service";
import { DEFAULT_DEVELOPER_EVALUATION_SCOPE } from "./developer-evaluation-judgment.prompt";

/** Catalog entry published to the llm module (ADR-043). */
export const DEVELOPER_EVALUATION_MODEL_SCOPE_DEFINITION: LlmScopeDefinition = {
  scope: DEFAULT_DEVELOPER_EVALUATION_SCOPE,
  label: "Developer evaluation",
};

/** Publishes this consumer's scope to the llm catalog at startup. */
@Injectable()
export class DeveloperEvaluationModelScopeRegistration implements OnModuleInit {
  constructor(private readonly catalog: LlmScopeCatalog) {}

  onModuleInit(): void {
    this.catalog.register(DEVELOPER_EVALUATION_MODEL_SCOPE_DEFINITION);
  }
}
