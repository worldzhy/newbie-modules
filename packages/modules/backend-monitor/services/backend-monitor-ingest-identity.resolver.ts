import { Inject, Injectable, UnauthorizedException } from "@nestjs/common";

import { Installation } from "@generated/prisma/client";
import { InstallationTouchThrottle } from "@modules/security/installation/installation-touch-throttle";
import {
  BackendMonitorApplicationRefResolver,
  backendMonitorApplicationRefResolverToken,
} from "../ports/application-ref.resolver";
import { BackendMonitorFacts, BackendMonitorInstallationService } from "./backend-monitor-installation.service";

export interface BackendMonitorIngestIdentity {
  installationId: string;
  /** Resolved via the host-bound BackendMonitorApplicationRefResolver; stamped as application_id on ClickHouse rows. */
  applicationId: string;
}

/**
 * Maps an authenticated installation to the identity stamped on ClickHouse
 * rows.
 *
 * Token verification (format, SHA-256 hash, indexed lookup, revocation, kind)
 * is the shared InstallationAuthGuard (nightwatch-backend ADR-078), which puts
 * the resolved `Installation` on the request. This class only resolves the
 * host-bound application identity and keeps the liveness/fact write throttled
 * — that is a throughput concern, not a credential one.
 */
@Injectable()
export class BackendMonitorIngestIdentityResolver {
  private readonly touchThrottle = new InstallationTouchThrottle();

  constructor(
    private readonly installations: BackendMonitorInstallationService,
    @Inject(backendMonitorApplicationRefResolverToken)
    private readonly applicationRefs: BackendMonitorApplicationRefResolver,
  ) {}

  /**
   * Returns installationId plus the resolved applicationId. Throws
   * UnauthorizedException when the installation has no mappable application
   * identity.
   */
  resolveForIngest(installation: Installation): BackendMonitorIngestIdentity {
    const applicationId = installation.externalRef
      ? this.applicationRefs.resolveApplicationId(installation.externalRef)
      : null;
    if (!applicationId) {
      throw new UnauthorizedException("Invalid backend monitor report token.");
    }
    return { installationId: installation.id, applicationId };
  }

  /** Throttled liveness/fact refresh, at most once per throttle interval. */
  async touchOnIngest(installationId: string, facts: BackendMonitorFacts): Promise<void> {
    await this.touchThrottle.runIfDue(installationId, () => this.installations.touchOnIngest(installationId, facts));
  }
}
