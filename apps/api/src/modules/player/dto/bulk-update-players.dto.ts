import { ArrayMinSize, IsArray, IsEnum, IsOptional, IsString } from "class-validator";
import { PlayerRole } from "@repo/database_postgres";

export class BulkUpdatePlayersDto {
  @IsString()
  auctionId!: string;

  @IsArray()
  @ArrayMinSize(1, { message: "Select at least one player to update" })
  @IsString({ each: true })
  playerIds!: string[];

  @IsOptional()
  @IsString()
  categoryId?: string | null;

  @IsOptional()
  @IsEnum(PlayerRole, { message: "Invalid player role" })
  role?: PlayerRole;
}
