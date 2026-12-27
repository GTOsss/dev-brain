import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ProjectsModule } from '../projects/projects.module';
import { HarnessModule } from '../harness/harness.module';
import { LanguagesController } from './controllers/languages.controller';
import { LanguagePackLoader } from './registry/language-pack.loader';
import { ProjectSettingsService } from './registry/project-settings.service';
import { LanguageRegistryService } from './registry/language-registry.service';
import { LanguagePackManagerService } from './registry/language-pack-manager.service';
import { ProviderStatusService } from './providers/provider-status.service';
import { LanguageServerInstallerService } from './providers/language-server-installer.service';
import { WorkspaceFilesService } from './workspace/workspace-files.service';
import { LanguageTicketService } from './gateway/language-ticket.service';
import { LanguageSessionRegistry } from './gateway/language-session-registry.service';
import { LanguagesGateway } from './gateway/languages.gateway';
import { LanguageIntelligenceService } from './intelligence/language-intelligence.service';

@Module({
  imports: [AuthModule, ProjectsModule, HarnessModule],
  controllers: [LanguagesController],
  providers: [
    LanguagePackLoader,
    ProjectSettingsService,
    LanguageRegistryService,
    LanguagePackManagerService,
    ProviderStatusService,
    LanguageServerInstallerService,
    WorkspaceFilesService,
    LanguageTicketService,
    LanguageSessionRegistry,
    LanguagesGateway,
    LanguageIntelligenceService,
  ],
  exports: [
    LanguagePackLoader,
    ProjectSettingsService,
    LanguageRegistryService,
    ProviderStatusService,
    WorkspaceFilesService,
    LanguageIntelligenceService,
    LanguageSessionRegistry,
    LanguageRegistryService,
  ],
})
export class LanguagesModule {}
