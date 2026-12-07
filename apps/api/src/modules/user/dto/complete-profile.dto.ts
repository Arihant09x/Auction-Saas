import { Transform } from "class-transformer";
import { IsNotEmpty, IsOptional, IsString, IsUrl, Matches, MaxLength, MinLength } from "class-validator";

export class CompleteProfileDto {
  @Transform(({ value }) => (typeof value === "string" ? value.replace(/[\s-]/g, "").trim() : value))
  @IsString()
  @IsNotEmpty({ message: "Mobile number is required" })
  @Matches(/^(?:\+91)?[6-9]\d{9}$/, {
    message: "Please enter a valid 10-digit Indian mobile number",
  })
  mobile!: string;

  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: "City is required" })
  @MinLength(2, { message: "City must be at least 2 characters" })
  @MaxLength(100, { message: "City must be at most 100 characters" })
  city!: string;

  @IsOptional()
  @IsString()
  @IsUrl({ require_tld: false }, { message: "Profile URL must be a valid URL" })
  profileUrl?: string;

  @IsOptional()
  @IsString()
  @MinLength(8, { message: "Password must be at least 8 characters long" })
  password?: string;
}
