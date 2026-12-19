-- HR Portal - SQL Server schema (fresh install)
IF DB_ID('db88517') IS NULL CREATE DATABASE db88517;
GO
USE db88517;
GO

IF OBJECT_ID('dbo.Company') IS NULL
CREATE TABLE dbo.Company (
  Id        INT IDENTITY(1,1) PRIMARY KEY,
  Name      NVARCHAR(150) NOT NULL,
  Address   NVARCHAR(300) NULL,
  City      NVARCHAR(100) NULL,
  Phone     VARCHAR(30)   NULL,
  Email     VARCHAR(150)  NULL,
  Website   VARCHAR(150)  NULL,
  LogoUrl   VARCHAR(300)  NULL,
  CreatedAt DATETIME2 NOT NULL DEFAULT SYSDATETIME()
);

IF OBJECT_ID('dbo.Employees') IS NULL
CREATE TABLE dbo.Employees (
  Id               INT IDENTITY(1,1) PRIMARY KEY,
  EmpCode          VARCHAR(30)   NOT NULL UNIQUE,
  Name             NVARCHAR(100) NOT NULL,
  Email            VARCHAR(150)  NOT NULL UNIQUE,
  PasswordHash     VARCHAR(200)  NOT NULL,
  MustChangePassword BIT NOT NULL DEFAULT 1,
  Role             VARCHAR(20)   NOT NULL DEFAULT 'EMPLOYEE', -- ADMIN(CEO/MD) | HR | MANAGER | EMPLOYEE
  ManagerId        INT NULL REFERENCES dbo.Employees(Id),
  Department       NVARCHAR(100) NULL,
  Designation      NVARCHAR(100) NULL,
  Phone            VARCHAR(30)   NULL,
  Gender           VARCHAR(10)   NULL,
  DOB              DATE NULL,
  Address          NVARCHAR(300) NULL,
  EmergencyContact NVARCHAR(150) NULL,
  PhotoUrl         VARCHAR(300)  NULL,
  JoinDate         DATE NULL,
  IsActive         BIT NOT NULL DEFAULT 1,
  CreatedAt        DATETIME2 NOT NULL DEFAULT SYSDATETIME()
);

IF OBJECT_ID('dbo.LeaveTypes') IS NULL
CREATE TABLE dbo.LeaveTypes (
  Id     INT IDENTITY(1,1) PRIMARY KEY,
  Code   VARCHAR(10) NOT NULL UNIQUE,
  Name   VARCHAR(50) NOT NULL,
  IsPaid BIT NOT NULL DEFAULT 1   -- paid types share the monthly paid-leave quota
);

IF OBJECT_ID('dbo.LeaveRequests') IS NULL
CREATE TABLE dbo.LeaveRequests (
  Id             INT IDENTITY(1,1) PRIMARY KEY,
  EmployeeId     INT NOT NULL REFERENCES dbo.Employees(Id),
  LeaveTypeId    INT NOT NULL REFERENCES dbo.LeaveTypes(Id),
  FromDate       DATE NOT NULL,
  ToDate         DATE NOT NULL,
  Days           DECIMAL(5,1) NOT NULL,
  Reason         NVARCHAR(500) NULL,
  Status         VARCHAR(15) NOT NULL DEFAULT 'PENDING', -- PENDING|APPROVED|REJECTED|CANCELLED
  ApproverId     INT NULL REFERENCES dbo.Employees(Id),
  ApproverRemark NVARCHAR(300) NULL,
  CreatedAt      DATETIME2 NOT NULL DEFAULT SYSDATETIME(),
  DecidedAt      DATETIME2 NULL
);

IF OBJECT_ID('dbo.PermissionRequests') IS NULL
CREATE TABLE dbo.PermissionRequests (
  Id             INT IDENTITY(1,1) PRIMARY KEY,
  EmployeeId     INT NOT NULL REFERENCES dbo.Employees(Id),
  PermDate       DATE NOT NULL,
  FromTime       VARCHAR(5) NOT NULL,
  ToTime         VARCHAR(5) NOT NULL,
  Hours          DECIMAL(4,2) NOT NULL,
  Reason         NVARCHAR(500) NULL,
  Status         VARCHAR(15) NOT NULL DEFAULT 'PENDING',
  ApproverId     INT NULL REFERENCES dbo.Employees(Id),
  ApproverRemark NVARCHAR(300) NULL,
  CreatedAt      DATETIME2 NOT NULL DEFAULT SYSDATETIME(),
  DecidedAt      DATETIME2 NULL
);

IF OBJECT_ID('dbo.Attendance') IS NULL
CREATE TABLE dbo.Attendance (
  Id          INT IDENTITY(1,1) PRIMARY KEY,
  EmployeeId  INT NOT NULL REFERENCES dbo.Employees(Id),
  WorkDate    DATE NOT NULL,
  Mode        VARCHAR(10) NULL,                 -- OFFICE | WFH
  CheckIn     DATETIME2 NULL,
  CheckOut    DATETIME2 NULL,
  WorkHours   DECIMAL(5,2) NULL,                -- net of breaks
  Status      VARCHAR(15) NOT NULL DEFAULT 'PRESENT', -- PRESENT|ABSENT|LEAVE
  ArrivalType VARCHAR(10) NULL,                 -- ON_TIME | GRACE | LATE
  IsLate      BIT NOT NULL DEFAULT 0,
  Latitude    DECIMAL(9,6) NULL,
  Longitude   DECIMAL(9,6) NULL,
  IpAddress   VARCHAR(45) NULL,                 -- network the user checked in from
  Remark      NVARCHAR(200) NULL,
  CONSTRAINT UX_Attendance UNIQUE (EmployeeId, WorkDate)
);

IF OBJECT_ID('dbo.Breaks') IS NULL
CREATE TABLE dbo.Breaks (
  Id        INT IDENTITY(1,1) PRIMARY KEY,
  Name      NVARCHAR(50) NOT NULL,
  StartTime VARCHAR(5) NOT NULL,   -- HH:mm
  EndTime   VARCHAR(5) NOT NULL
);

IF OBJECT_ID('dbo.AttendanceBreaks') IS NULL
CREATE TABLE dbo.AttendanceBreaks (
  Id           INT IDENTITY(1,1) PRIMARY KEY,
  AttendanceId INT NOT NULL REFERENCES dbo.Attendance(Id) ON DELETE CASCADE,
  StartedAt    DATETIME2 NOT NULL,
  EndedAt      DATETIME2 NULL
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='UX_AttendanceBreaks_Active' AND object_id=OBJECT_ID('dbo.AttendanceBreaks'))
CREATE UNIQUE INDEX UX_AttendanceBreaks_Active ON dbo.AttendanceBreaks (AttendanceId) WHERE EndedAt IS NULL;

IF OBJECT_ID('dbo.Holidays') IS NULL
CREATE TABLE dbo.Holidays (
  Id          INT IDENTITY(1,1) PRIMARY KEY,
  HolidayDate DATE NOT NULL UNIQUE,
  Name        NVARCHAR(100) NOT NULL
);

IF OBJECT_ID('dbo.Settings') IS NULL
CREATE TABLE dbo.Settings ([Key] VARCHAR(50) PRIMARY KEY, [Value] VARCHAR(200) NOT NULL);
GO

IF NOT EXISTS (SELECT 1 FROM dbo.LeaveTypes)
INSERT INTO dbo.LeaveTypes (Code, Name, IsPaid) VALUES
 ('CL','Casual Leave',1), ('SL','Sick Leave',1), ('LOP','Loss of Pay',0);
GO
-- Company, admin (CEO/MD), default timings and breaks are created by the in-app Setup wizard.
