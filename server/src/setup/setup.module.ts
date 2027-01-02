import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '../entities/user.entity';
import { OpencodeModule } from '../opencode/opencode.module';
import { SetupController } from './setup.controller';
import { SetupService } from './setup.service';

@Module({
  imports: [TypeOrmModule.forFeature([User]), OpencodeModule],
  controllers: [SetupController],
  providers: [SetupService],
})
export class SetupModule {}
