import { UserRole } from '../entities/user.entity';

export interface JwtUser {
  id: string;
  username: string;
  role: UserRole;
}
