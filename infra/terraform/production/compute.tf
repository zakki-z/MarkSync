# The single server that runs the Compose stack. Ansible installs Docker and deploys; Terraform only
# creates the machine, its disks and its address.

# Every new EBS volume in this region is encrypted, including ones created outside Terraform.
resource "aws_ebs_encryption_by_default" "on" {
  enabled = true
}

# Canonical's current Ubuntu 24.04 image, which ships with the SSM agent.
data "aws_ssm_parameter" "ubuntu" {
  name = "/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id"
}

resource "aws_instance" "app" {
  ami                     = data.aws_ssm_parameter.ubuntu.insecure_value
  instance_type           = var.instance_type
  subnet_id               = aws_subnet.public.id
  vpc_security_group_ids  = [aws_security_group.web.id]
  iam_instance_profile    = aws_iam_instance_profile.app.name
  disable_api_termination = var.protect_instance

  # IMDSv2 only, and one hop, so containers cannot read the instance's credentials.
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = var.root_volume_gb
    encrypted   = true
  }

  tags = { Name = local.name }

  lifecycle {
    # A newer Ubuntu image must not replace the running server; patch it with Ansible instead.
    ignore_changes = [ami]
  }

  depends_on = [aws_ebs_encryption_by_default.on]
}

resource "aws_ebs_volume" "data" {
  availability_zone = local.az
  type              = "gp3"
  size              = var.data_volume_gb
  encrypted         = true

  tags = {
    Name     = "${local.name}-data"
    Snapshot = "${local.name}-data"
  }
}

# Shows up on the instance as an NVMe disk whose serial is the volume id; Ansible mounts it.
resource "aws_volume_attachment" "data" {
  device_name = "/dev/sdf"
  volume_id   = aws_ebs_volume.data.id
  instance_id = aws_instance.app.id
}

# Fixed public address for the DNS record marksync.quantrest.com.
resource "aws_eip" "app" {
  domain   = "vpc"
  instance = aws_instance.app.id

  tags = { Name = local.name }

  depends_on = [aws_internet_gateway.main]
}
