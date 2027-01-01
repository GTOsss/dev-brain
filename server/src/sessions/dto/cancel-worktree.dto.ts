import { IsBoolean, IsOptional } from 'class-validator';

export class CancelWorktreeDto {
  /**
   * true — пользователь явно выключил тумблер «Ветка»: запоминаем отказ от
   * автоматической ветки. false/не задано — отмена из-за удаления задачи из
   * черновика: отказ сбрасывается, повторное добавление задачи создаст ветку.
   */
  @IsBoolean()
  @IsOptional()
  disableAuto?: boolean;
}
